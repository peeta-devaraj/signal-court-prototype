const basis = 10000;

export function cutoffMarks(dataset) {
  const cutoff = Date.parse(dataset.question.cutoff);
  return dataset.marks.filter(({ at, availableAt, close }) => Date.parse(at) <= Date.parse(availableAt)
    && Date.parse(availableAt) <= cutoff && Number.isSafeInteger(close) && close > 0);
}

export function checkDrawdown(path, triggerBps) {
  const observations = path.filter(({ value, at }) => Number.isSafeInteger(value) && value > 0 && Number.isFinite(Date.parse(at)))
    .toSorted((a, b) => Date.parse(a.at) - Date.parse(b.at));
  let peak = 0;
  let drawdownBps = null;
  let firstTriggeredAt = null;
  for (const { at, value } of observations) {
    peak = Math.max(peak, value);
    drawdownBps = Number(BigInt(peak - value) * 10000n / BigInt(peak));
    if (drawdownBps >= triggerBps) firstTriggeredAt ??= at;
  }
  return { known: !!observations.length, drawdownBps, triggered: firstTriggeredAt !== null, firstTriggeredAt };
}

function runStress(weights, policy) {
  const sectors = [...new Set(weights.map(({ sector }) => sector).filter(Boolean))].sort();
  const shocks = [
    { label: 'Broad market', shockBps: policy.broadShockBps, applies: () => true },
    ...weights.map(({ assetId }) => ({
      label: `Issuer ${assetId}`, shockBps: policy.issuerShockBps, applies: (row) => row.assetId === assetId,
    })),
    ...sectors.map((sector) => ({
      label: `Sector ${sector}`, shockBps: policy.sectorShockBps, applies: (row) => row.sector === sector,
    })),
  ];
  return shocks.map(({ label, shockBps, applies }) => {
    const contributions = weights.filter(applies).map(({ assetId, targetBps }) => ({ assetId, lossNumerator: targetBps * shockBps }));
    const lossNumerator = contributions.reduce((sum, row) => sum + row.lossNumerator, 0);
    return { label, shockBps, lossNumerator, lossBps: lossNumerator / basis, contributions };
  });
}

export function sizePortfolio(dataset, policy, { targets, suspended = [], nav = dataset.nav } = {}) {
  const assets = dataset.assets.toSorted((a, b) => a.id < b.id ? -1 : a.id === b.id ? 0 : 1);
  const marks = cutoffMarks(dataset).toSorted((a, b) => Date.parse(b.at) - Date.parse(a.at)
    || Date.parse(b.availableAt) - Date.parse(a.availableAt));
  const drawdown = checkDrawdown(nav.filter(({ at }) => Date.parse(at) <= Date.parse(dataset.question.cutoff)), policy.drawdownTriggerBps);
  const equalTarget = assets.length ? Math.floor(policy.grossCapBps / assets.length) : 0;
  const sectorUsed = new Map();
  let grossUsed = 0;
  let weights = assets.map(({ id, sector }) => {
    const mark = marks.find(({ assetId }) => assetId === id) ?? null;
    const requestedBps = targets ? (targets[id] ?? 0) : equalTarget;
    if (!Number.isFinite(requestedBps) || requestedBps < 0) throw new Error(`Invalid paper target for ${id}`);
    const sectorBps = sectorUsed.get(sector) ?? 0;
    const eligible = Boolean(sector && mark && !suspended.includes(id) && drawdown.known && !drawdown.triggered);
    const targetBps = eligible ? Math.floor(Math.min(requestedBps, policy.issuerCapBps,
      policy.sectorCapBps - sectorBps, policy.grossCapBps - grossUsed)) : 0;
    grossUsed += targetBps;
    sectorUsed.set(sector, sectorBps + targetBps);
    return { assetId: id, sector, targetBps, requestedBps, referenceMark: dataset.restrictMarks ? null : mark, eligible };
  });
  const preStress = runStress(weights, policy);
  const worstPreScaleNumerator = Math.max(...preStress.map(({ lossNumerator }) => lossNumerator));
  const ceilingNumerator = policy.stressCeilingBps * basis;
  const allocation = {
    basketSize: assets.length,
    equalTargetBps: targets ? null : equalTarget,
    preStressGrossBps: grossUsed,
    preStressWeights: weights.map(({ assetId, targetBps }) => [assetId, targetBps]),
    limitingScenarios: preStress.filter(({ lossNumerator }) => lossNumerator === worstPreScaleNumerator).map(({ label }) => label),
    stressRetainedFraction: worstPreScaleNumerator > ceilingNumerator ? ceilingNumerator / worstPreScaleNumerator : 1,
  };
  if (worstPreScaleNumerator > ceilingNumerator) {
    weights = weights.map((row) => ({ ...row, targetBps: Math.floor(row.targetBps * ceilingNumerator / worstPreScaleNumerator) }));
  }
  const stress = runStress(weights, policy);
  const grossBps = weights.reduce((sum, { targetBps }) => sum + targetBps, 0);
  const cashBps = basis - grossBps;
  const sectorExposures = Object.fromEntries([...sectorUsed.keys()].filter(Boolean).map((sector) =>
    [sector, weights.filter((row) => row.sector === sector).reduce((sum, { targetBps }) => sum + targetBps, 0)]));
  const worstLossBps = Math.max(...stress.map(({ lossBps }) => lossBps));
  const checks = {
    issuer: weights.every(({ targetBps }) => Number.isInteger(targetBps) && targetBps >= 0 && targetBps <= policy.issuerCapBps),
    sector: Object.values(sectorExposures).every((value) => value <= policy.sectorCapBps),
    gross: grossBps <= policy.grossCapBps,
    cash: cashBps >= 0 && grossBps + cashBps === basis,
    stress: stress.every(({ lossNumerator }) => lossNumerator <= ceilingNumerator),
    drawdown: drawdown.known && !drawdown.triggered || grossBps === 0,
  };
  if (!Object.values(checks).every(Boolean)) throw new Error('Paper targets failed a post-rounding policy check.');
  return {
    weights, cashBps, grossBps, sectorExposures, drawdown, stress, worstLossBps, checks, allocation,
    worstPreScaleLossBps: worstPreScaleNumerator / basis,
    markConvention: dataset.markConvention,
    fillStatus: 'UNFILLED_TARGETS',
    suspended,
  };
}

export function orderedWeights(portfolio) {
  return [...portfolio.weights.map(({ assetId, targetBps }) => [assetId, targetBps]), ['CASH', portfolio.cashBps]];
}
