export function eligibleDocument(document, time, publishers) {
  return publishers.some(({ id }) => id === document.publisherId)
    && Date.parse(document.publishedAt) <= Date.parse(document.availableAt)
    && Date.parse(document.availableAt) <= Date.parse(time);
}

export function passageSelectors(document) {
  let start = 0;
  return document.text.split('\n').map((line) => {
    const end = start + Array.from(line).length;
    const selector = { sourceId: document.id, revision: document.revision, start, end };
    start = end + 1;
    return selector;
  });
}

export function validateCitation(documents, selector) {
  const document = documents.find(({ id, revision }) => id === selector.sourceId && revision === selector.revision);
  if (!document) return { valid: false, reason: 'UNKNOWN_SOURCE_REVISION' };
  const { start, end } = selector;
  const points = Array.from(document.text);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= end || end > points.length) {
    return { valid: false, reason: 'INVALID_OFFSETS' };
  }
  return {
    valid: true,
    wholeLine: (start === 0 || points[start - 1] === '\n') && (end === points.length || points[end] === '\n'),
    citation: {
      ...selector,
      publisherId: document.publisherId,
      publishedAt: document.publishedAt,
      availableAt: document.availableAt,
      locator: document.locator,
      ...(document.url ? { url: document.url, retrievedAt: document.retrievedAt, offsetBasis: 'Canonical excerpt text' } : {}),
      quote: points.slice(start, end).join(''),
      canonicalText: document.text,
    },
  };
}

function canonicalFact(structural, parseCanonical) {
  if (!structural.valid || !structural.wholeLine) return null;
  const fact = parseCanonical(structural.citation.quote);
  const publicationDate = new Date(structural.citation.publishedAt);
  const publishedOn = Number.isFinite(publicationDate.getTime()) ? publicationDate.toISOString().slice(0, 10) : null;
  if (!fact || (fact.reportedOn && fact.reportedOn !== publishedOn)) return null;
  return { ...fact, reportedOn: publishedOn };
}

const requiredAttributes = ['assetId', 'kind', 'percentage', 'upperPercentage', 'fiscalPeriod', 'unit', 'polarity', 'modality'];

export function checkSupport(claim, structural, parseCanonical) {
  if (!structural.valid) return { supported: false, reason: 'STRUCTURE_FAILED' };
  const found = canonicalFact(structural, parseCanonical);
  const supported = Boolean(found && requiredAttributes.every((key) => found[key] === claim[key])
    && (!claim.reportedOn || claim.reportedOn === found.reportedOn)
    && (!claim.occurredOn || claim.occurredOn === found.occurredOn));
  return { supported, reason: supported ? 'MATCHING_CLAIM' : 'PASSAGE_DOES_NOT_SUPPORT_CLAIM' };
}

export function documentClaims(document, parseCanonical) {
  return passageSelectors(document).flatMap((selector) => {
    const structural = validateCitation([document], selector);
    const claim = canonicalFact(structural, parseCanonical);
    return claim ? [{ claim, selector }] : [];
  });
}

export function retrieveCandidates(claim, eligibleClaims) {
  return eligibleClaims.filter((candidate) => candidate.claim.assetId === claim.assetId && candidate.claim.kind === claim.kind);
}
