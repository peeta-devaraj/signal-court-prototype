import { createDesk, hash } from './desk.mjs';
import { checkSupport, passageSelectors, validateCitation } from './evidence.mjs';
import { orderedWeights, sizePortfolio } from './portfolio.mjs';

export function citationDiagnostic({ dataset, interpretInput, parseCanonical, examples }) {
  const document = dataset.documents.find(({ id }) => id === 'SYN-D01');
  const selector = passageSelectors(document)[1];
  const structural = validateCitation(dataset.documents, selector);
  const wrong = checkSupport(interpretInput(examples.material).claim, structural, parseCanonical);
  const right = checkSupport(parseCanonical(structural.citation.quote), structural, parseCanonical);
  const invalid = validateCitation(dataset.documents, { ...selector, end: Array.from(document.text).length + 1 });
  return { structural, wrong, right, invalid };
}

export function cutoffDiagnostic(input, policy) {
  const original = createDesk(input, policy).original;
  const { dataset } = input;
  const cutoff = Date.parse(dataset.question.cutoff);
  const preCutoff = {
    ...dataset,
    documents: dataset.documents.filter(({ availableAt }) => Date.parse(availableAt) <= cutoff),
    marks: dataset.marks.filter(({ availableAt }) => Date.parse(availableAt) <= cutoff),
    history: dataset.history.filter(({ availableAt }) => Date.parse(availableAt) < cutoff),
  };
  const earlier = createDesk({ ...input, dataset: preCutoff }, policy).original;
  const fingerprint = ({ decision }) => hash({
    eligibleSources: decision.evidence.map(({ citation }) => citation.sourceId),
    baseline: { samples: decision.baseline.samples, successes: decision.baseline.successes, ids: decision.baseline.eligibleIds },
    court: decision.court,
    paper: decision.portfolio,
  });
  return {
    original: fingerprint(original), physicallyTrimmed: fingerprint(earlier),
    asOf: original.originalCutoff,
    excludedLabelIds: original.decision.baseline.excludedIds,
    probabilityBps: original.decision.court.probabilityBps,
  };
}

export function riskDiagnostic({ dataset }, policy) {
  const targets = Object.fromEntries(dataset.assets.map(({ id }) => [id, 8700.9]));
  const nav = [
    { at: '2032-03-31T16:00:00Z', value: 10000 },
    { at: '2032-04-01T16:00:00Z', value: 11000 },
    { at: dataset.question.cutoff, value: 9900 },
  ];
  const clipped = sizePortfolio(dataset, policy, { targets });
  const cashOnTrigger = sizePortfolio(dataset, policy, { targets, nav });
  const stricterPolicy = { ...policy, stressCeilingBps: Math.max(0, policy.stressCeilingBps - 1) };
  const rounded = sizePortfolio(dataset, stricterPolicy, { targets });
  const summarize = (book) => ({
    weights: orderedWeights(book), grossBps: book.grossBps, sectorExposures: book.sectorExposures,
    worstLossBps: book.worstLossBps, worstPreScaleLossBps: book.worstPreScaleLossBps,
    drawdown: book.drawdown, checks: book.checks,
  });
  return {
    targets, clipped: summarize(clipped),
    nav, cashOnTrigger: summarize(cashOnTrigger),
    roundingCeilingBps: stricterPolicy.stressCeilingBps, rounded: summarize(rounded),
  };
}
