import { readFile } from 'node:fs/promises';
import { comparisonKey, issuedAt, marketDeadline, marketPrices, marketStart } from './market-data.mjs';
import { runCourt } from './forecast.mjs';

const q1 = 'https://www.sec.gov/Archives/edgar/data/1067491/000106749126000034/exv99w02.htm';
const q2 = 'https://www.sec.gov/Archives/edgar/data/1067491/000106749126000044/exv99w01.htm';
const sectorSource = 'https://www.niftyindices.com/Factsheet/ind_nifty_it.pdf';
const period = 'FY27';
const filingFile = new URL('../.sc02-local/infosys-filings.json', import.meta.url);
const RANGE = '(\\d{1,3}(?:\\.\\d{1,2})?)\\s*%?\\s*(?:-|–|to)\\s*(\\d{1,3}(?:\\.\\d{1,2})?)\\s*(?:%|percent|per cent)';
const dollars = /TCV of large deal wins was \$(\d+(?:\.\d+)?) billion, with \d+% net new\./iu;
const q1Guidance = new RegExp(`^Revenue growth of ${RANGE} in constant currency$`, 'iu');
const margin = new RegExp(`^Operating margin of ${RANGE}$`, 'iu');

const release = (id, url, publishedAt, availableAt, timestampSource) => ({
  id, revision: '1', publisherId: 'INFOSYS-LTD', url, publishedAt, availableAt,
  locator: 'Infosys IFRS USD earnings release · Canonical excerpt text', timestampSource,
});
const releases = [
  release('INFY-FY27-Q1-6K-99.2', q1, '2026-07-23T13:25:00Z', '2026-07-23T16:08:54Z',
    'https://www.sec.gov/Archives/edgar/data/1067491/000106749126000034/0001067491-26-000034-index.htm'),
  release('INFY-FY27-Q2-6K-99.1', q2, '2026-10-23T12:34:00Z', '2026-10-23T18:30:00Z',
    'https://www.prnewswire.com/news-releases/infosys-differentiated-ai-strategy-and-a-sharp-focus-on-value-unlock-propels-29-sequential-growth-in-ai-revenues-302918081.html'),
];

const fact = (kind, value, high = null) => ({ assetId: 'INFY', kind, percentage: Number(value),
  upperPercentage: high === null ? null : Number(high), fiscalPeriod: period,
  unit: kind === 'deals' ? 'USD-billion' : kind === 'revenue-guidance' ? 'constant-currency-percent-range' : 'percent-range',
  polarity: 'affirmed', modality: 'factual', reportedOn: null, occurredOn: null });

function parseCanonical(text) {
  const wins = dollars.exec(text);
  if (wins && wins[0] === text) return fact('deals', wins[1]);
  const guide = q1Guidance.exec(text);
  if (guide) return normalizeRange('revenue-guidance', guide[1], guide[2]).claim;
  const operating = margin.exec(text);
  return operating ? normalizeRange('margin-guidance', operating[1], operating[2]).claim : null;
}

async function loadFilings(path) {
  try {
    const raw = await readFile(path, 'utf8');
    if (raw.length > 8000) throw new Error('Unexpected filing import size.');
    const packet = JSON.parse(raw);
    if (packet.version !== 1 || typeof packet.retrievedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T[\d:]+Z$/u.test(packet.retrievedAt)
      || !Number.isFinite(Date.parse(packet.retrievedAt)) || Date.parse(packet.retrievedAt) < Date.parse(releases[1].availableAt)) {
      throw new Error('Invalid filing import metadata.');
    }
    const documents = ['q1', 'q2'].map((key, index) => {
      const lines = packet[key];
      const expected = index === 0 ? ['deals', 'revenue-guidance'] : ['margin-guidance', 'revenue-guidance'];
      if (!Array.isArray(lines) || lines.length !== expected.length || lines.some((line) => typeof line !== 'string' || line.length > 400 || /[\r\n]/u.test(line))
        || lines.map((line) => parseCanonical(line)?.kind).sort().join(',') !== expected.join(',')) throw new Error('Unexpected filing excerpt shape.');
      return { ...releases[index], retrievedAt: packet.retrievedAt, text: lines.join('\n') };
    });
    return { documents, status: 'Authorized local excerpt import', retrievedAt: packet.retrievedAt };
  } catch (error) {
    return { documents: [], status: error.code === 'ENOENT' ? 'Local filing excerpts are missing' : 'Invalid local filing import' };
  }
}

const ambiguous = { claim: null, reason: 'AMBIGUOUS_CLAIM', message: 'Unable to interpret one affirmative guidance range. If you intend a separate claim, submit it explicitly with the structured form.' };
const ambiguousQualifiers = /\b(?:would|might|could|if|denied|not|never|no|rumou?red|basis points?|percentage points?|and|but|or|ignore)\b|[;\r\n]/iu;
const inputGrammar = new RegExp(`^(?:on (\\d{4}-\\d{2}-\\d{2}), )?Infosys (?:reported|disclosed|revised|retained) FY ?27 (constant-currency revenue growth|operating margin) guidance (?:of |to |at )?${RANGE}\\.?$`, 'iu');
const assistedGrammar = new RegExp(`^For FY ?27, (?:Infosys|INFY)[’']s guidance for (constant-currency revenue growth|operating margin) is ${RANGE}\\.?$`, 'iu');

function interpretInput(text) {
  const match = inputGrammar.exec(text.trim());
  if (!match) return ambiguous;
  const reportedOn = match[1] ?? null;
  if (reportedOn) {
    const instant = new Date(`${reportedOn}T00:00:00Z`);
    if (!Number.isFinite(instant.getTime()) || instant.toISOString().slice(0, 10) !== reportedOn) return ambiguous;
  }
  const kind = match[2].toLowerCase().startsWith('constant') ? 'revenue-guidance' : 'margin-guidance';
  return normalizeRange(kind, match[3], match[4], reportedOn);
}

function normalizeRange(kind, low, high, reportedOn = null) {
  return Number(low) >= 0 && Number(low) <= Number(high) && Number(high) <= 100
    ? { claim: { ...fact(kind, low, high), reportedOn }, reason: 'INTERPRETED' } : ambiguous;
}

export function interpretStructured(guidance) {
  const { assetId, fiscalPeriod, metric, units, lower, upper, affirmative } = guidance ?? {};
  const valid = typeof assetId === 'string' && /^[A-Z][A-Z0-9-]{0,11}$/u.test(assetId)
    && typeof fiscalPeriod === 'string' && /^FY\d{2}$/u.test(fiscalPeriod)
    && ['revenue-guidance', 'margin-guidance'].includes(metric) && ['percent', 'basis-points'].includes(units)
    && Number.isFinite(lower) && Number.isFinite(upper) && lower >= 0 && upper >= lower
    && upper <= (units === 'percent' ? 100 : 10000) && affirmative === true;
  if (!valid) return { ...ambiguous, message: 'Enter one issuer, fiscal period, metric, unit and ordered range. Confirm the statement is affirmative.' };
  const claim = { ...fact(metric, lower, upper), assetId, fiscalPeriod };
  if (units === 'basis-points') claim.unit = units;
  return { claim, reason: 'INTERPRETED' };
}

export function modelGuidance(text, kind) {
  const extracted = assistedGrammar.exec(text.trim());
  if (!extracted || ambiguousQualifiers.test(text)) return ambiguous;
  const expected = extracted[1].toLowerCase().startsWith('constant') ? 'revenue-guidance' : 'margin-guidance';
  return kind === expected ? normalizeRange(kind, extracted[2], extracted[3]) : ambiguous;
}

function classify(claim, dataset, citation) {
  if (claim.kind === 'deals') return { scope: 'context', roleHint: 'upside', rule: 'DEAL_WINS',
    description: 'Disclosed total contract value supports a demand thesis. It is an order measure with uncertain revenue timing.' };
  if (claim.kind === 'margin-guidance') return { scope: 'none', rule: 'MARGIN_OUTSIDE_RULE',
    description: 'The desk has only declared a rule for changes in FY27 constant-currency revenue guidance.' };
  if (Date.parse(citation.availableAt) <= Date.parse(dataset.question.cutoff)) return { scope: 'context', roleHint: 'downside', rule: 'PRIOR_GUIDANCE',
    description: 'The issued low single-digit outlook limits the near-term growth thesis. Guidance is forward-looking.' };
  const earlier = dataset.documents.find(({ id }) => id === releases[0].id)?.text.split('\n')
    .map(parseCanonical).find((item) => item?.kind === claim.kind);
  if (!earlier) return { scope: 'none', rule: 'NO_PRIOR_GUIDANCE', description: 'No eligible earlier range was imported for comparison.' };
  const direction = Math.sign(claim.percentage + claim.upperPercentage - earlier.percentage - earlier.upperPercentage);
  return direction ? { scope: 'forecast', roleHint: direction < 0 ? 'downside' : 'upside', rule: 'REVENUE_GUIDANCE_MIDPOINT', moveBps: direction * 250,
    description: 'Compare FY27 constant-currency revenue guidance midpoints. A verified directional revision moves the 28-day forecast 2.5 points by an unvalidated scenario rule.' }
    : { scope: 'none', rule: 'NO_MIDPOINT_CHANGE', description: 'No signed change in the guidance midpoint.' };
}

function marketPanel(baseline, evidence, policy) {
  const court = runCourt(baseline, evidence, policy);
  for (const [role, index] of [['upside', 0], ['downside', 1]]) {
    const context = evidence.find(({ effect }) => effect.roleHint === role);
    if (context && !court.proposals[index].evidenceId) court.proposals[index] = {
      ...court.proposals[index], stance: 'Context', evidenceId: context.id, reason: context.effect.description,
    };
  }
  court.disagreement = 'The deal pipeline supports the favorable thesis. Near-term revenue guidance qualifies it.';
  court.challenges = evidence.filter(({ effect }) => effect.roleHint).map(({ effect }) => ({
    by: 'Source skeptic', to: 'Judge', question: 'How much does this disclosure establish about 28-day returns?', answer: effect.description,
  }));
  court.judge.reason = 'Use the historical event-rate prior. Only a verified change to the declared guidance metric moves its scenario probability.';
  court.judge.uncertainty = 'Order value and company guidance are disclosed facts about the company’s statements. Their effect on relative returns is unvalidated.';
  court.proposals[2].reason = 'Check both facts against the dated filings. Neither disclosed figure by itself measures future excess returns.';
  court.proposals[2].evidenceIds = evidence.map(({ id }) => id);
  return court;
}

export async function loadMarketReplay({ filingsPath = process.env.SC03_FILINGS_JSON ?? filingFile, loadPrices = marketPrices } = {}) {
  const [filings, prices] = await Promise.all([loadFilings(filingsPath), loadPrices()]);
  const dataset = {
    id: 'sc03-infy-nifty50-oct2026', mode: 'Real historical Infosys replay', reviewAt: '2026-10-24T06:00:00Z',
    question: { id: 'SC02-INFY-NIFTY50-28D', title: 'October 2026 replay · Infosys versus NIFTY 50', assetId: 'INFY',
      benchmarkId: 'NIFTY50', comparisonKey, cutoff: issuedAt, deadline: `${marketDeadline}T10:00:00Z`, horizonDays: 28,
      resolution: `Compare NSE INFY EQ and NIFTY 50 price returns from ${marketStart} to ${marketDeadline} at the exchange close. A market holiday moves the endpoint to the first following NSE session. A missing paired close leaves the event unresolved. Ties resolve No. Dividends are excluded and split or bonus windows require verified adjustment or exclusion.` },
    publishers: [{ id: 'INFOSYS-LTD', claimKinds: ['deals', 'revenue-guidance', 'margin-guidance'] }],
    documents: filings.documents, assets: [{ id: 'INFY', sector: 'Information Technology' }],
    history: prices.history.length >= 4 ? prices.history : [], marks: prices.marks, nav: [], restrictMarks: true,
    markConvention: 'A favorable cited case and a probability above 50% are required for an equity request. Without verified NAV, the risk policy keeps the book in cash. No fills are assumed.',
    research: { mode: 'historical-replay', stock: prices.stockInfo, benchmark: prices.benchmarkInfo, sectorSource,
      pricePolicy: 'Price returns on unadjusted closes for the checked split/bonus-free interval. Dividends are excluded.',
      samplePolicy: 'Fixed 28-calendar-day grid, first following benchmark session within seven days, shared boundary closes, no overlapping holding periods when windows share boundaries. Missing paired endpoints are excluded.',
      excludedWindows: prices.excluded, minimumWindows: 4, observedWindows: prices.history.length,
      statementRefresh: `${filings.status}. Direct issuer retrieval is unavailable in this replay.`,
      filingCaptureAt: filings.retrievedAt ?? null,
      priceVisibility: 'Raw prices and full documents are not exported or provided for third-party display.' },
  };
  const currentGuidance = filings.documents[1]?.text.split('\n').map(parseCanonical) ?? [];
  const range = (kind) => {
    const item = currentGuidance.find((entry) => entry?.kind === kind);
    return `${item.percentage}%-${item.upperPercentage}%`;
  };
  const examples = currentGuidance.length ? {
    material: `Infosys revised FY27 constant-currency revenue growth guidance to ${range('revenue-guidance')}.`,
    irrelevant: `Infosys retained FY27 operating margin guidance at ${range('margin-guidance')}.`,
  } : {};
  const contradicts = (claim, sourced, citation) => /-guidance$/u.test(claim.kind)
    && claim.assetId === sourced.assetId && claim.kind === sourced.kind && claim.fiscalPeriod === sourced.fiscalPeriod && claim.unit === sourced.unit
    && (claim.percentage !== sourced.percentage || claim.upperPercentage !== sourced.upperPercentage)
    && (claim.reportedOn ? sourced.reportedOn === claim.reportedOn : citation.sourceId === releases[1].id);
  const paperTargets = (court, evidence, policy) => ({ INFY: court.probabilityBps > 5000
    && evidence.some(({ effect }) => effect.roleHint === 'upside') ? policy.issuerCapBps : 0 });
  return { dataset, examples, interpretInput, interpretStructured, parseCanonical, classify, panel: marketPanel, contradicts, paperTargets };
}
