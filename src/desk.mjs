import { createHash } from 'node:crypto';
import { checkSupport, documentClaims, eligibleDocument, retrieveCandidates, validateCitation } from './evidence.mjs';
import { effectFor, historicalBaseline, runCourt } from './forecast.mjs';
import { cutoffMarks, orderedWeights, sizePortfolio } from './portfolio.mjs';

const runtime = 'Deterministic rules. No live model calls.';
export const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const factId = ({ assetId, kind, percentage, unit, polarity, modality, occurredOn, upperPercentage, fiscalPeriod }) =>
  [assetId, kind, percentage, unit, polarity, modality, occurredOn, ...(upperPercentage === undefined ? [] : [upperPercentage, fiscalPeriod])]
    .map((value) => value ?? '-').join('/');

function reviewClaim(input, candidate, claimed, time) {
  const { dataset, parseCanonical, classify = effectFor } = input;
  const structural = validateCitation(dataset.documents, candidate.selector);
  const semantic = checkSupport(claimed, structural, parseCanonical);
  const document = dataset.documents.find(({ id, revision }) => id === candidate.selector.sourceId && revision === candidate.selector.revision);
  const publisher = dataset.publishers.find(({ id }) => id === document?.publisherId);
  const eligible = Boolean(document && eligibleDocument(document, time, dataset.publishers)
    && publisher.claimKinds.includes(claimed.kind));
  return {
    id: factId(candidate.claim), claim: candidate.claim, citation: structural.citation,
    checks: { structural: structural.valid, semantic: semantic.supported, eligible },
    effect: eligible && semantic.supported ? classify(candidate.claim, dataset, structural.citation) : null,
  };
}

function isSupported({ checks }) {
  return checks.structural && checks.semantic && checks.eligible;
}

const documentsAt = (dataset, time) => dataset.documents.filter((doc) => eligibleDocument(doc, time, dataset.publishers));
const claimsAt = ({ dataset, parseCanonical }, time) => documentsAt(dataset, time).flatMap((document) => documentClaims(document, parseCanonical));

export function initialEvidence(input) {
  const cutoff = input.dataset.question.cutoff;
  return [...new Map(claimsAt(input, cutoff).map((candidate) => reviewClaim(input, candidate, candidate.claim, cutoff))
    .filter((item) => isSupported(item) && item.effect.scope !== 'none').map((item) => [item.id, item])).values()];
}

export function createDesk(input, policy, modelCourt) {
  const { dataset, interpretInput, panel = runCourt } = input;
  const baseline = historicalBaseline(dataset);
  const cutoff = dataset.question.cutoff;
  const originalEvidence = initialEvidence(input);
  const originalSuspensions = [...new Set(originalEvidence.filter(({ effect }) => effect.scope === 'portfolio')
    .map(({ claim }) => claim.assetId))];
  const reviewCandidates = claimsAt(input, dataset.reviewAt);
  const policyHash = hash(policy);
  const datasetHash = hash(dataset);
  const eligibleSourceIds = documentsAt(dataset, cutoff).map(({ id }) => id);
  const eligibleMarks = cutoffMarks(dataset);
  const originalCutoff = {
    time: cutoff,
    eligibleSourceIds,
    excludedSourceIds: dataset.documents.filter(({ id }) => !eligibleSourceIds.includes(id)).map(({ id }) => id),
    eligibleMarks: dataset.restrictMarks ? [] : eligibleMarks,
    excludedMarkCount: dataset.marks.length - eligibleMarks.length,
  };
  const counters = { analyst: 0, model: 0, optimizer: 0 };
  const analyze = (evidence) => {
    counters.analyst += 1;
    return panel(baseline, evidence, policy);
  };
  const allocate = (suspended, court, evidence) => {
    counters.optimizer += 1;
    return sizePortfolio(dataset, policy, { suspended, targets: input.paperTargets?.(court, evidence, policy) });
  };
  const decision = (court, portfolio, evidence) => {
    const contents = { question: dataset.question, baseline, court, portfolio, evidence, datasetHash, policyHash };
    return { id: hash(contents), ...contents };
  };
  const initialCourt = analyze(originalEvidence);
  if (modelCourt) {
    counters.model += modelCourt.calls.filter(({ attempted }) => attempted).length;
    initialCourt.modelCourt = modelCourt;
  }
  const original = decision(initialCourt, allocate(originalSuspensions, initialCourt, originalEvidence), originalEvidence);
  const issuedReceipt = {
    type: 'original-decision', runtime: modelCourt?.status === 'fresh' ? 'Fresh local decision selections with deterministic arithmetic'
      : counters.model ? 'Local decision inference attempted. Deterministic fallback used.' : runtime,
    dataMode: dataset.mode, datasetId: dataset.id,
    policy, originalCutoff, decision: original, executions: { ...counters },
    ...(dataset.research ? { research: dataset.research } : {}),
  };
  let current = original;
  let sequence = 0;
  const history = [];

  function rerun(text, interpreted, submission = { kind: 'free-text' }) {
    if (typeof text !== 'string' || !text.trim() || text.length > 2000) throw new Error('Enter a feed item of 1 to 2,000 characters.');
    const before = current;
    const previousExecutions = { ...counters };
    const interpretation = interpreted ?? interpretInput(text);
    const { claim } = interpretation;
    const matches = claim ? retrieveCandidates(claim, reviewCandidates) : [];
    const reviews = matches.map((candidate) => reviewClaim(input, candidate, claim, dataset.reviewAt));
    const matched = reviews.find(isSupported);
    let reason = claim ? 'NO_INDEPENDENT_SUPPORT' : 'UNABLE_TO_INTERPRET';
    let contradiction = null;
    if (matched) {
      const seen = before.evidence.some(({ id }) => matched.id === id);
      const scope = matched.effect.scope;
      if (scope === 'none' || scope === 'context') reason = 'VERIFIED_BUT_IRRELEVANT';
      else if (seen || (scope === 'portfolio' && before.portfolio.suspended.includes(claim.assetId))) reason = 'ALREADY_ADMITTED';
      else {
        const evidence = [...before.evidence, matched];
        const court = scope === 'forecast' ? analyze(evidence) : before.court;
        const portfolio = scope === 'portfolio' ? allocate([...before.portfolio.suspended, claim.assetId], court, evidence) : before.portfolio;
        current = decision(court, portfolio, evidence);
        reason = 'ADMITTED';
      }
    } else if (claim) {
      const conflict = reviews.find(({ claim: alternative, citation, checks }) => checks.structural && checks.eligible
        && input.contradicts?.(claim, alternative, citation)
        && checkSupport(alternative, validateCitation(dataset.documents, citation), input.parseCanonical).supported);
      if (conflict) {
        reason = 'CONTRADICTED';
        contradiction = { claim: conflict.claim, citation: conflict.citation, checks: { structural: true, semantic: true, eligible: true } };
      }
    }
    const executions = Object.fromEntries(Object.keys(counters).map((key) => [key, counters[key] - previousExecutions[key]]));
    const accepted = reason === 'ADMITTED';
    const verificationExecutions = interpretation.execution ? [interpretation.execution] : [];
    const reviewRuntime = verificationExecutions.some(({ status }) => status === 'fresh')
      ? 'Fresh verification-only local inference. Decision processing was deterministic.'
      : verificationExecutions.some(({ attempted }) => attempted) ? 'Verification-only inference attempted without a valid fresh result. Decision processing was deterministic.' : runtime;
    const contents = {
      type: accepted ? 'accepted-rerun' : 'rejected-item', sequence: ++sequence,
      dataMode: dataset.mode, runtime: reviewRuntime, datasetHash, policyHash, originalId: original.id,
      forecastCutoff: cutoff, evidenceReviewAt: dataset.reviewAt,
      input: { text, hash: hash(text), provenance: submission.kind === 'structured' ? 'Unverified structured claim' : 'Unverified paste', ...submission }, accepted, reason,
      interpretation,
      verificationExecutions,
      verification: matched ?? null,
      contradiction,
      processing: { claimNormalized: Boolean(claim), evidenceCandidatesChecked: reviews.length, materialityEvaluated: Boolean(matched) },
      eligibleIndependentSourceIds: [...new Set(reviews.filter(isSupported).map(({ citation }) => citation.sourceId))],
      before: { id: before.id, probabilityBps: before.court.probabilityBps, orderedWeights: orderedWeights(before.portfolio) },
      after: { id: current.id, probabilityBps: current.court.probabilityBps, orderedWeights: orderedWeights(current.portfolio) },
      appliedScope: accepted ? matched.effect.scope : 'none',
      executions,
    };
    const receipt = { id: hash(contents), ...contents };
    history.push(receipt);
    return receipt;
  }

  return {
    original: issuedReceipt,
    get current() { return current; },
    get counters() { return { ...counters }; },
    get history() { return history.slice(); },
    get reruns() { return history.filter(({ accepted }) => accepted); },
    get rejections() { return history.filter(({ accepted }) => !accepted); },
    reset() {
      current = original;
      sequence = 0;
      history.length = 0;
      Object.assign(counters, issuedReceipt.executions);
    },
    rerun,
  };
}
