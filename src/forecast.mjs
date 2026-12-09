const basis = 10000;

export function historicalBaseline(dataset) {
  const cutoff = Date.parse(dataset.question.cutoff);
  const matching = dataset.history.filter((row) => row.comparisonKey === dataset.question.comparisonKey);
  const eligible = matching.filter((row) => (row.outcome === 0 || row.outcome === 1)
    && Date.parse(row.resolvedAt) <= Date.parse(row.availableAt)
    && Date.parse(row.availableAt) < cutoff);
  const successes = eligible.filter(({ outcome }) => outcome === 1).length;
  return {
    mode: eligible.length ? `${dataset.research ? 'Historical' : 'Synthetic'} past-only event rate (Laplace smoothed)` : 'Unvalidated fallback',
    probabilityBps: Math.round(basis * (successes + 1) / (eligible.length + 2)),
    successes,
    samples: eligible.length,
    eligibleIds: eligible.map(({ id }) => id),
    excludedIds: matching.filter((row) => !eligible.includes(row)).map(({ id }) => id),
    ...(dataset.research ? { windows: eligible.map(({ start, end, outcome }) => ({ start, end, outcome })) } : {}),
  };
}

export function resolveQuestion(question, marks) {
  const close = (assetId, at) => marks.find((mark) => mark.assetId === assetId && mark.at === at
    && Number.isSafeInteger(mark.close) && mark.close > 0)?.close;
  const initialAsset = close(question.assetId, question.cutoff);
  const finalAsset = close(question.assetId, question.deadline);
  const initialIndex = close(question.benchmarkId, question.cutoff);
  const finalIndex = close(question.benchmarkId, question.deadline);
  if ([initialAsset, finalAsset, initialIndex, finalIndex].includes(undefined)) return null;
  return Number(BigInt(finalAsset) * BigInt(initialIndex) > BigInt(finalIndex) * BigInt(initialAsset));
}

export function effectFor(claim, dataset) {
  if (claim.kind === 'trading-suspension' && dataset.assets.some(({ id }) => id === claim.assetId)) {
    return { scope: 'portfolio', rule: 'TRADING_SUSPENSION', description: 'Set a suspended asset’s target to zero and reapply portfolio constraints.' };
  }
  if (claim.assetId === dataset.question.assetId) {
    const forecastRules = {
      'signed-orders': [65, 200, 'SIGNED_ORDER_COVERAGE', 'Order coverage of at least 65% supports the upside case.'],
      'input-costs': [12, -200, 'INPUT_COST_PRESSURE', 'Input cost inflation of at least 12% supports the downside case.'],
      'order-cancellation': [10, -500, 'BINDING_ORDER_CANCELLATION', 'A binding cancellation of at least 10% of committed backlog lowers the forecast by up to 5 points.'],
      'capacity-expansion': [20, 300, 'CAPACITY_EXPANSION', 'A confirmed expansion of at least 20% supports the upside case.'],
    };
    const rule = forecastRules[claim.kind];
    if (rule && claim.percentage >= rule[0]) {
      const [, moveBps, code, description] = rule;
      return { scope: 'forecast', moveBps, rule: code, description };
    }
  }
  return { scope: 'none', rule: 'NO_MATERIAL_RULE', description: 'The claim meets no predeclared forecast or portfolio condition.' };
}

export function runCourt(baseline, evidence, policy) {
  const forecastEvidence = evidence.filter(({ effect }) => effect.scope === 'forecast');
  const upside = forecastEvidence.reduce((best, item) =>
    item.effect.moveBps > (best?.effect.moveBps ?? 0) ? item : best, null);
  const downside = forecastEvidence.reduce((best, item) =>
    item.effect.moveBps < (best?.effect.moveBps ?? 0) ? item : best, null);
  const sources = [...new Set(forecastEvidence.map(({ citation }) => citation.publisherId))];
  const upward = upside?.effect.moveBps ?? 0;
  const downward = downside?.effect.moveBps ?? 0;
  const proposals = [
    { role: 'Upside analyst', stance: upward ? 'Raise' : 'Hold', moveBps: upward, evidenceId: upside?.id ?? null,
      reason: upside?.effect.description ?? 'No eligible positive driver met the rule.' },
    { role: 'Downside analyst', stance: downward ? 'Lower' : 'Hold', moveBps: downward, evidenceId: downside?.id ?? null,
      reason: downside?.effect.description ?? 'No eligible adverse driver met the rule.' },
    { role: 'Source skeptic', stance: 'Hold pending checks', moveBps: 0,
      evidenceIds: forecastEvidence.map(({ id }) => id),
      reason: sources.length === 1 ? 'One provenance channel supports both sides. The releases establish the disclosed events. How those events translate into excess returns is unmeasured.'
        : 'Require each driver to pass source eligibility, anchor, exact fact and materiality checks.' },
  ];
  const challenges = [
    { by: proposals[0].role, to: proposals[1].role, question: 'Does the adverse disclosure meet the downside threshold?',
      answer: downside?.effect.description ?? 'No eligible adverse driver met the threshold.' },
    { by: proposals[1].role, to: proposals[0].role, question: 'Does the positive disclosure meet the upside threshold?',
      answer: upside?.effect.description ?? 'No eligible positive driver met the threshold.' },
    { by: proposals[2].role, to: 'Judge', question: 'Are the passages eligible, structurally valid and semantically supported?',
      answer: `${forecastEvidence.length} forecast driver(s) passed the evidence gate. Reserve judgment on how strongly they predict returns.` },
  ];
  const rawMoveBps = upward + downward;
  const capped = Math.max(-policy.forecastMoveCapBps, Math.min(policy.forecastMoveCapBps, rawMoveBps));
  const probabilityBps = Math.max(0, Math.min(basis, baseline.probabilityBps + capped));
  const disagreement = upward && downward ? 'The upside analyst proposes an increase and the downside analyst proposes a decrease.'
    : 'The skeptic requires evidence checks before any directional proposal can move the baseline.';
  return {
    proposals, challenges, disagreement,
    judge: {
      reason: 'Retain the strongest eligible positive and negative drivers. Opposing moves offset and repeated evidence earns no extra weight.',
      uncertainty: 'The registers support the disclosed conditions. Their effect on excess returns has no empirical estimate in this fixture.',
      appliedEvidence: [upside?.id, downside?.id].filter(Boolean),
      rawMoveBps,
      appliedMoveBps: probabilityBps - baseline.probabilityBps,
      arithmetic: `${baseline.probabilityBps} + (${upward}) + (${downward}) basis points before policy and probability bounds`,
    },
    probabilityBps,
  };
}
