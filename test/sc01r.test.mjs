import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { buildServer, start } from '../server.mjs';
import { loadFixture, readPolicy } from '../src/data.mjs';
import { createDesk } from '../src/desk.mjs';
import { checkSupport, passageSelectors, validateCitation } from '../src/evidence.mjs';

const input = loadFixture();
const policy = readPolicy();
const newDesk = () => createDesk(input, policy);
const noExecutions = { analyst: 0, model: 0, optimizer: 0 };
const requested = 'SYN-A1 reports that a binding cancellation affected 18% of its committed backlog.';

test('R1 — requested paraphrase and three different constructions produce the same committed decision', () => {
  const original = newDesk().rerun(input.examples.material);
  const paraphrases = [requested,
    'A binding cancellation eliminated 18 percent of SYN-A1’s committed backlog.',
    'SYN-A1 says 18 per cent of its committed backlog was cancelled under a binding agreement.',
    '18% of the committed backlog was subject to a binding cancellation, according to SYN-A1.',
  ];
  assert.equal(original.after.probabilityBps, 5700);
  for (const text of paraphrases) {
    const receipt = newDesk().rerun(text);
    assert.equal(receipt.accepted, true, text);
    assert.deepEqual(receipt.after, original.after, text);
    assert.deepEqual(receipt.verification, original.verification, text);
    assert.equal(receipt.verification.citation.quote, input.examples.material);
    assert.notEqual(receipt.id, original.id);
  }
});

test('R1 — contrary or ambiguous claims cannot inherit support or run the desk', () => {
  const cases = [
    ['SYN-A1 reports that a binding cancellation affected 19% of its committed backlog.', 'INTERPRETED'],
    ['SYN-B2 reports that a binding cancellation affected 18% of its committed backlog.', 'INTERPRETED'],
    ['SYN-A1 reports that a binding cancellation did not affect 18% of its committed backlog.', 'NEGATED_CLAIM'],
    ['SYN-A1 reports that a binding cancellation might affect 18% of its committed backlog.', 'NONFACTUAL_CLAIM'],
    ['SYN-A1 reports that a binding cancellation affected 18 percentage points of its committed backlog.', 'UNSUPPORTED_UNITS'],
    ['SYN-A1 reports that a binding cancellation affected 18% of SYN-B2’s committed backlog.', 'AMBIGUOUS_CLAIM'],
    ['SYN-A1 reports that a binding cancellation affected 18% of its committed backlog and then reversed it.', 'AMBIGUOUS_CLAIM'],
  ];
  const desk = newDesk();
  const frozen = desk.current;
  const counters = desk.counters;
  for (const [text, interpretation] of cases) {
    const result = desk.rerun(text);
    assert.equal(result.reason, interpretation === 'INTERPRETED' ? 'NO_INDEPENDENT_SUPPORT' : 'UNABLE_TO_INTERPRET', text);
    assert.equal(result.interpretation.reason, interpretation);
    assert.equal(result.verification, null);
    assert.deepEqual(result.eligibleIndependentSourceIds, []);
    assert.deepEqual(result.before, result.after);
    assert.deepEqual(result.executions, noExecutions);
  }
  assert.strictEqual(desk.current, frozen);
  assert.deepEqual(desk.counters, counters);
});

test('R1 — support compares units, polarity, modality and date assertions independently of retrieval', () => {
  const doc = input.dataset.documents.find(({ id }) => id === 'SYN-D03');
  const structural = validateCitation([doc], passageSelectors(doc)[1]);
  const claim = input.interpretInput(requested).claim;
  assert.equal(checkSupport(claim, structural, input.parseCanonical).supported, true);
  for (const change of [{ unit: 'basis-points' }, { polarity: 'negated' }, { modality: 'hypothetical' },
    { reportedOn: '2032-04-04' }, { occurredOn: '2032-04-05' }]) {
    assert.deepEqual(checkSupport({ ...claim, ...change }, structural, input.parseCanonical), {
      supported: false, reason: 'PASSAGE_DOES_NOT_SUPPORT_CLAIM',
    });
  }
  const dated = newDesk().rerun('On 2032-04-05, ' + requested);
  assert.equal(dated.accepted, true);
  assert.equal(dated.verification.claim.reportedOn, '2032-04-05');
  assert.equal(newDesk().rerun('On 2032-04-04, ' + requested).accepted, false);
  assert.equal(newDesk().rerun('On 2032-02-30, ' + requested).interpretation.reason, 'INVALID_DATE');
  assert.equal(newDesk().rerun(requested.replace(/\.$/u, ' on 2032-04-05.')).accepted, false);
});

test('R1 — alternate wording is a duplicate and an unsupported rumor preserves the latest decision', () => {
  const desk = newDesk();
  const admitted = desk.rerun(requested);
  const latest = desk.current;
  const counters = desk.counters;
  const duplicate = desk.rerun(input.examples.material);
  const rumor = desk.rerun(input.examples.unsupported);
  assert.equal(duplicate.reason, 'ALREADY_ADMITTED');
  assert.equal(rumor.reason, 'NO_INDEPENDENT_SUPPORT');
  for (const receipt of [duplicate, rumor]) {
    assert.deepEqual(receipt.before, admitted.after);
    assert.deepEqual(receipt.after, admitted.after);
    assert.deepEqual(receipt.executions, noExecutions);
  }
  assert.strictEqual(desk.current, latest);
  assert.deepEqual(desk.counters, counters);
  assert.deepEqual(desk.history, [admitted, duplicate, rumor]);
});

test('R2 — server resumes a version-bound review, rejects invalid references and resets explicitly', async (t) => {
  const server = start(0, buildServer(input, policy));
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}`;
  async function request(path, body, status) {
    const response = await fetch(url + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(response.status, status);
    return response.json();
  }
  const initial = await request('/api/session', {}, 201);
  const { receipt: accepted } = await request('/api/rerun', { sessionId: initial.id, text: requested }, 200);
  const { receipt: rejected, ...snapshot } = await request('/api/rerun', { sessionId: initial.id, text: input.examples.unsupported }, 200);
  assert.deepEqual(snapshot.history, [accepted, rejected]);
  assert.deepEqual(snapshot.counters, { analyst: 2, model: 0, optimizer: 1 });
  const resume = (reference, status) => request('/api/session', { resume: reference }, status);
  await resume({ ...initial.reference, datasetHash: 'a'.repeat(64) }, 409);
  await resume({ ...initial.reference, policyHash: 'b'.repeat(64) }, 409);
  await resume({ ...initial.reference, version: 2 }, 409);
  await resume({ ...initial.reference, id: 'malformed' }, 400);
  await resume({ ...initial.reference, id: '00000000-0000-4000-8000-000000000000' }, 410);
  const restored = await resume(initial.reference, 200);
  for (const key of ['original', 'current', 'counters', 'history', 'rejections']) assert.deepEqual(restored[key], snapshot[key]);
  const reset = await request('/api/session', { resetSessionId: initial.id }, 200);
  assert.deepEqual(reset, initial);
  assert.deepEqual(await resume(initial.reference, 200), reset);
});

test('R3 — initial allocation trace reconciles equal requests, caps, limiting scenarios and scale', () => {
  const { portfolio } = newDesk().current;
  assert.deepEqual(portfolio.allocation, {
    basketSize: 4, equalTargetBps: 2000, preStressGrossBps: 8000,
    preStressWeights: [['SYN-A1', 2000], ['SYN-B2', 2000], ['SYN-C3', 2000], ['SYN-D4', 2000]],
    limitingScenarios: ['Broad market', 'Sector Industrials'], stressRetainedFraction: 0.75,
  });
  assert.ok(portfolio.weights.every(({ targetBps }) => targetBps === 1500));
  assert.equal(portfolio.cashBps, 4000);
});
