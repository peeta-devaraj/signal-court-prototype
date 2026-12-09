import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { loadFixture, readPolicy } from './src/data.mjs';
import { createDesk, hash, initialEvidence } from './src/desk.mjs';
import { citationDiagnostic, cutoffDiagnostic, riskDiagnostic } from './src/diagnostics.mjs';
import { loadMarketReplay, modelGuidance } from './src/market-desk.mjs';
import { refreshBenchmark } from './src/market-data.mjs';
import { interpretWithModel, localModel, runModelCourt } from './src/inference.mjs';

const host = '127.0.0.1';
const sessionVersion = 1;
const hashSyntax = /^[0-9a-f]{64}$/u;
const idSyntax = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const staticFiles = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.mjs', ['app.mjs', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
]);

function send(response, status, data, type = 'application/json; charset=utf-8') {
  response.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    'Referrer-Policy': 'no-referrer',
  });
  response.end(type.startsWith('application/json') ? JSON.stringify(data) : data);
}

async function readBody(request) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') throw new Error('Expected JSON.');
  let length = 0;
  const chunks = [];
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 16000) throw new Error('Feed request is too large.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export function buildServer(input = loadFixture(), policy = readPolicy(process.env.SC_POLICY_FILE), { benchmarkFetcher = fetch, openMarket = loadMarketReplay } = {}) {
  const sessions = new Map();
  const inFlight = new Set();
  const policyHash = hash(policy);
  let benchmarkRefresh = null;
  const state = (desk) => ({
    original: desk.original, current: desk.current, counters: desk.counters, history: desk.history, rejections: desk.rejections,
  });
  const sessionState = (id, active) => ({
    id, reference: { id, version: sessionVersion, datasetHash: active.desk.original.decision.datasetHash, policyHash },
    ...state(active.desk), examples: active.input.examples, reviewAt: active.input.dataset.reviewAt, mode: active.mode,
    ...(active.mode === 'market' ? { benchmarkRefresh } : {}),
  });
  const server = createServer(async (req, res) => {
    const origin = `http://${host}:${server.address().port}`;
    if (req.headers.host !== `${host}:${server.address().port}` || (req.headers.origin && req.headers.origin !== origin)) {
      return send(res, 403, { error: 'Use the Signal Court loopback URL.' });
    }
    const path = new URL(req.url, origin).pathname;
    try {
      if (req.method === 'GET' && path === '/favicon.ico') {
        res.writeHead(204).end();
        return;
      }
      if (req.method === 'GET' && staticFiles.has(path)) {
        const [file, type] = staticFiles.get(path);
        return send(res, 200, readFileSync(new URL(`./public/${file}`, import.meta.url)), type);
      }
      if (req.method === 'GET' && path === '/api/fixture-checks' && input.dataset.mode === 'synthetic fixture') {
        return send(res, 200, { citation: citationDiagnostic(input), cutoff: cutoffDiagnostic(input, policy), risk: riskDiagnostic(input, policy) });
      }
      if (req.method === 'POST' && (path === '/api/session' || path === '/api/rerun' || path === '/api/market-refresh')) {
        let body;
        try {
          body = await readBody(req);
        } catch {
          return send(res, 400, { error: 'Send a valid JSON feed request within the size limit.' });
        }
        if (path === '/api/market-refresh') {
          benchmarkRefresh = await refreshBenchmark(benchmarkFetcher);
          return send(res, 200, benchmarkRefresh);
        }
        if (path === '/api/session') {
          if (body && Object.hasOwn(body, 'resume')) {
            const ref = body.resume;
            if (!ref || typeof ref.id !== 'string' || !idSyntax.test(ref.id) || !Number.isInteger(ref.version)
              || typeof ref.datasetHash !== 'string' || !hashSyntax.test(ref.datasetHash)
              || typeof ref.policyHash !== 'string' || !hashSyntax.test(ref.policyHash)) {
              return send(res, 400, { error: 'The saved review reference is malformed.' });
            }
            const active = sessions.get(ref.id);
            if (ref.version !== sessionVersion || ref.policyHash !== policyHash || active && ref.datasetHash !== active.desk.original.decision.datasetHash) {
              return send(res, 409, { error: 'The saved review uses a different session, dataset or policy version.' });
            }
            if (!active) return send(res, 410, { error: 'The saved review is no longer available in this local server process.' });
            return send(res, 200, sessionState(ref.id, active));
          }
          const previous = sessions.get(body?.resetSessionId);
          if (previous) {
            if (inFlight.has(body.resetSessionId)) return send(res, 409, { error: 'A review is in progress.' });
            previous.desk.reset();
            return send(res, 200, sessionState(body.resetSessionId, previous));
          }
          const id = randomUUID();
          const mode = body?.mode === 'market' ? 'market' : 'synthetic';
          const selected = mode === 'market' ? await openMarket() : input;
          const model = mode === 'market' ? await localModel() : null;
          const court = model ? await runModelCourt(model, initialEvidence(selected)) : undefined;
          const active = { input: selected, mode, model, desk: createDesk(selected, policy, court) };
          if (sessions.size >= 64) sessions.delete(sessions.keys().next().value);
          sessions.set(id, active);
          return send(res, 201, sessionState(id, active));
        }
        const active = sessions.get(body?.sessionId);
        if (!active) return send(res, 404, { error: 'This local review session expired. Start a new review.' });
        const structured = Object.hasOwn(body, 'guidance');
        if (!structured && (typeof body.text !== 'string' || !body.text.trim() || body.text.length > 2000)) {
          return send(res, 400, { error: 'Enter a feed item of 1 to 2,000 characters.' });
        }
        if (structured && (Object.hasOwn(body, 'text') || !active.input.interpretStructured)) {
          return send(res, 400, { error: 'Submit either a paste or a structured market claim.' });
        }
        if (Object.hasOwn(body, 'clarifies') && (!structured || !active.desk.rejections.some(({ id, input }) => id === body.clarifies && input.kind === 'free-text'))) {
          return send(res, 400, { error: 'Clarification must refer to a rejected paste in this review.' });
        }
        if (inFlight.has(body.sessionId)) return send(res, 409, { error: 'A review is in progress.' });
        inFlight.add(body.sessionId);
        try {
          let receipt;
          if (structured) {
            const permitted = ['assetId', 'fiscalPeriod', 'metric', 'units', 'lower', 'upper', 'affirmative'];
            if (!body.guidance || typeof body.guidance !== 'object' || Object.keys(body.guidance).some((key) => !permitted.includes(key))) {
              return send(res, 400, { error: 'Use only the structured guidance fields. Extra statements remain separate.' });
            }
            const interpreted = active.input.interpretStructured(body.guidance);
            if (!interpreted.claim) return send(res, 400, { error: interpreted.message });
            const { assetId, fiscalPeriod, metric, units, lower, upper } = body.guidance;
            const label = `${assetId} ${fiscalPeriod} ${metric}, ${lower} to ${upper} ${units}`;
            receipt = active.desk.rerun(label, interpreted, { kind: 'structured', structured: body.guidance,
              ...(body.clarifies ? { clarifies: body.clarifies } : {}) });
          } else {
            const interpreted = active.model
              ? await interpretWithModel(active.model, body.text, active.input.interpretInput(body.text), modelGuidance) : undefined;
            receipt = active.desk.rerun(body.text, interpreted);
          }
          return send(res, 200, { ...state(active.desk), receipt });
        } finally {
          inFlight.delete(body.sessionId);
        }
      }
      return send(res, 404, { error: 'Page not found.' });
    } catch (error) {
      console.error(error);
      return send(res, 500, { error: 'The local desk could not complete the request.' });
    }
  });
  return server;
}

export function start(port = Number(process.env.SC_PORT ?? 4173), server = buildServer()) {
  return server.listen(port, host);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = start();
  server.once('listening', () => console.log(`Signal Court listening on http://${host}:${server.address().port}/`));
}
