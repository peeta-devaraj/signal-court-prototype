// Controlled language for the synthetic register. Reporting and event forms are independent.
const entity = '[A-Z][A-Z0-9-]*';
const date = '\\d{4}-\\d{2}-\\d{2}';
const amount = '(?<value>\\d{1,3}(?:\\.\\d{1,2})?)\\s*(?:%|percent|per cent)';
const cancellation = 'binding (?:order )?cancellation';
const grammar = (pattern) => new RegExp(`^${pattern}$`, 'iu');
const reported = grammar(`(?:on (?<reportedOn>${date}), )?(?<entity>${entity}) (?:reported|reports|said|says|confirmed|disclosed)(?: that)? (?<event>.+)`);
const attributed = grammar(`(?<event>.+), (?:according to (?<entity>${entity})|(?<speaker>${entity}) (?:confirmed|reported|said))`);
const backlogAt = grammar(`(?<event>.+of the committed backlog) at (?<entity>${entity})`);
const ownedBacklog = grammar(`(?<before>.*)of (?<entity>${entity})'s committed backlog(?<after>.*)`);
const eventDate = grammar(`(?<event>.+) on (?<occurredOn>${date})`);
const forms = [
  { kind: 'signed-orders', unit: 'percent-order-coverage', patterns: [`signed order coverage of ${amount}`] },
  { kind: 'input-costs', unit: 'percent-input-cost-inflation', patterns: [`input cost inflation of ${amount}`] },
  { kind: 'order-cancellation', unit: 'percent-of-committed-backlog', patterns: [
    `(?:a )?${cancellation} of ${amount} of (?:its |the )?committed backlog`,
    `(?:a )?${cancellation} (?:affected|eliminated|removed) ${amount} of (?:its |the )?committed backlog`,
    `${amount} of (?:its |the )?committed backlog (?:was|has been) (?:cancelled|canceled) under a binding agreement`,
    `${amount} of (?:its |the )?committed backlog (?:was|has been) subject to a ${cancellation}`,
    `of (?:its |the )?committed backlog, ${amount} was affected by a ${cancellation}`,
  ] },
  { kind: 'capacity-expansion', unit: 'percent-capacity-expansion', patterns: [`a capacity expansion of ${amount}`] },
  { kind: 'trading-suspension', unit: null, patterns: ['a trading suspension in its primary market'] },
  { kind: 'design-review', unit: null, patterns: ['its annual report design review'] },
].flatMap(({ kind, unit, patterns }) => patterns.map((pattern) => ({ kind, unit, syntax: grammar(pattern) })));
const scheduled = grammar(`(?<entity>${entity}) scheduled (?<event>its annual report design review)`);

const failures = {
  AMBIGUOUS_CLAIM: 'The desk could not identify one supported claim form with an explicit issuer and event.',
  NEGATED_CLAIM: 'The item denies the event. It cannot inherit support for an affirmative event.',
  NONFACTUAL_CLAIM: 'The item presents uncertainty or a hypothetical event.',
  UNSUPPORTED_UNITS: 'The quantity uses an unsupported unit. This rule requires a percentage of committed backlog.',
  INVALID_QUANTITY: 'The percentage is outside the supported range.',
  INVALID_DATE: 'The item has an invalid report or event date. Use a calendar date in YYYY-MM-DD form.',
};
const reject = (reason) => ({ claim: null, reason, message: failures[reason] });

function validDate(value) {
  if (value === null) return true;
  const instant = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(instant.getTime()) && instant.toISOString().slice(0, 10) === value;
}

export function interpretInput(text) {
  const cleaned = text.trim().replaceAll('’', "'").replace(/[ \t]+/gu, ' ').replace(/\.$/u, '');
  if (/[\r\n]/u.test(cleaned)) return reject('AMBIGUOUS_CLAIM');
  if (/\b(?:not|never|no|denied|denies|didn't|wasn't)\b/iu.test(cleaned)) return reject('NEGATED_CLAIM');
  if (/\b(?:if|may|might|could|would|possibly|hypothetical|potential|rumou?red|unconfirmed|considering|expects?)\b/iu.test(cleaned)) return reject('NONFACTUAL_CLAIM');
  if (/\b(?:percentage[ -]points?|basis[ -]points?|bps)\b/iu.test(cleaned)) return reject('UNSUPPORTED_UNITS');

  const frame = (reported.exec(cleaned) ?? attributed.exec(cleaned) ?? scheduled.exec(cleaned) ?? backlogAt.exec(cleaned))?.groups;
  let event = frame?.event ?? cleaned;
  const when = eventDate.exec(event)?.groups;
  if (when) event = when.event;
  const ownership = ownedBacklog.exec(event)?.groups;
  if (ownership) event = `${ownership.before}of committed backlog${ownership.after}`;
  const assetId = (frame?.entity ?? frame?.speaker ?? ownership?.entity)?.toUpperCase();
  if (!assetId || (ownership && ownership.entity.toUpperCase() !== assetId)) return reject('AMBIGUOUS_CLAIM');
  const reportedOn = frame?.reportedOn ?? null;
  const occurredOn = when?.occurredOn ?? null;
  if (!validDate(reportedOn) || !validDate(occurredOn)) return reject('INVALID_DATE');

  for (const { kind, unit, syntax } of forms) {
    const match = syntax.exec(event);
    if (!match) continue;
    const percentage = match.groups?.value === undefined ? null : Number(match.groups.value);
    if (percentage !== null && percentage > 100) return reject('INVALID_QUANTITY');
    return { claim: { assetId, kind, percentage, unit, polarity: 'affirmed', modality: 'factual', reportedOn, occurredOn }, reason: 'INTERPRETED' };
  }
  return reject('AMBIGUOUS_CLAIM');
}

export function parseCanonical(text) {
  return interpretInput(text).claim;
}
