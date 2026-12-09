const $ = (id) => document.getElementById(id);
const labels = {
  material: 'Verified forecast shock', unsupported: 'Unsupported cancellation rumor', portfolio: 'Verified portfolio-only suspension',
  irrelevant: 'Verified but irrelevant', embedded: 'Document with embedded instruction', later: 'Release after the review clock',
};
const reasons = {
  ADMITTED: 'Admitted', NO_INDEPENDENT_SUPPORT: 'Rejected · No independent support at the review clock',
  VERIFIED_BUT_IRRELEVANT: 'Rejected · Verified but irrelevant', ALREADY_ADMITTED: 'Rejected · Duplicate of admitted evidence',
  CONTRADICTED: 'Rejected · Contradicted by eligible guidance', UNABLE_TO_INTERPRET: 'Rejected · Unable to interpret',
};
const pct = (bps) => `${(bps / 100).toFixed(4).replace(/\.?0+$/, '')}%`;
const points = (bps) => `${bps > 0 ? '+' : ''}${bps / 100} pp`;
const utc = (iso) => iso.replace('T', ' ').replace(/Z$/u, ' UTC');
const storageKey = 'signal-court.active-review';
let session;
let latest;
let clarifyingId;
let courtWasRestored = false;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function table(headers, rows) {
  const result = element('table');
  const head = result.createTHead().insertRow();
  headers.forEach((text) => {
    const cell = element('th', text);
    cell.scope = 'col';
    head.append(cell);
  });
  const body = result.createTBody();
  rows.forEach(([label, ...values]) => {
    const row = body.insertRow();
    const heading = element('th', label);
    heading.scope = 'row';
    row.append(heading, ...values.map((value) => element('td', value)));
  });
  return result;
}

function displayCitation(citation, description, checks) {
  const section = element('details');
  section.append(element('summary', `Source ${citation.sourceId} · revision ${citation.revision}`));
  section.append(element('p', `${citation.publisherId} · Published ${utc(citation.publishedAt)} · Available ${utc(citation.availableAt)}`, 'muted'));
  section.append(element('p', `${citation.locator} · Code points [${citation.start}, ${citation.end})`, 'muted'));
  if (citation.url) {
    const link = element('a', 'Open issuer filing');
    link.href = citation.url;
    link.target = '_blank';
    link.rel = 'noreferrer';
    section.append(link, element('p', `Excerpt observed ${utc(citation.retrievedAt)}`, 'muted'));
  }
  section.append(element('p', description));
  section.append(element('p', `Structural anchor ${checks.structural ? 'valid' : 'invalid'} · Semantic support ${checks.semantic ? 'passed' : 'failed'} · Source ${checks.eligible ? 'eligible' : 'ineligible'}`, 'muted'));
  const points = Array.from(citation.canonicalText);
  const canonical = element('pre');
  canonical.append(points.slice(0, citation.start).join(''), element('mark', citation.quote), points.slice(citation.end).join(''));
  section.append(canonical);
  return section;
}

function drawForecast({ question, baseline, court }, original) {
  const market = session.mode === 'market';
  $('question').textContent = question.title;
  $('resolution').textContent = question.resolution;
  $('replay-disclosure').hidden = !market;
  $('probability-label').textContent = market ? 'Replay probability' : 'Current commitment';
  const clocks = [[market ? 'Replay information cutoff' : 'Cutoff', question.cutoff], ['Resolution', question.deadline], ['Feed review', session.reviewAt]];
  $('clocks').replaceChildren(...clocks.map(([label, date]) => {
    const group = element('div');
    group.append(element('dt', label), element('dd', utc(date)));
    return group;
  }));
  $('baseline').textContent = pct(baseline.probabilityBps);
  const series = session.mode === 'market' ? 'historical' : 'synthetic';
  $('baseline-note').textContent = baseline.samples ? `${baseline.successes} of ${baseline.samples} earlier ${series} outcomes, with smoothing.` : baseline.mode;
  $('probability').textContent = pct(court.probabilityBps);
  $('commit-note').textContent = `${market ? 'Original replay' : 'Original'} ${pct(original.court.probabilityBps)} · ${question.horizonDays}-day horizon`;
}

function drawCourt({ court, evidence }) {
  const model = court.modelCourt;
  const fresh = model?.status === 'fresh';
  const roleLabels = { upside: 'Upside analyst', downside: 'Downside analyst', skeptic: 'Source skeptic' };
  const proposals = fresh ? model.proposals.map(({ role, reasoning, uncertainty, evidenceIds }) => ({
    role: roleLabels[role], stance: courtWasRestored ? 'Saved model selection' : 'Fresh model selection',
    reason: `${reasoning} Uncertainty: ${uncertainty}`, evidenceIds,
  })) : court.proposals;
  $('model-meta').textContent = fresh ? `${model.calls[0].model} · ${model.calls[0].runtime} · ${model.calls.length} ${courtWasRestored ? 'saved calls from issuance' : 'fresh calls'}`
    : model ? `Deterministic fallback. ${model.reason}` : session.mode === 'market' ? 'This rerun used the deterministic evidence rule.' : '';
  const sourceId = (index) => `analyst-source-${index}`;
  $('sources').replaceChildren(...evidence.map(({ citation, effect, checks }, index) => {
    const passage = displayCitation(citation, effect.description, checks);
    passage.id = sourceId(index);
    return passage;
  }));
  $('proposals').replaceChildren(...proposals.map((proposal) => {
    const row = element('div', undefined, 'proposal');
    row.append(element('h3', `${proposal.role} · ${proposal.stance}${proposal.moveBps === undefined ? '' : ` (${points(proposal.moveBps)})`}`),
      element('p', proposal.reason));
    const links = element('p', undefined, 'muted');
    const evidenceIds = proposal.evidenceIds ?? [proposal.evidenceId];
    for (const [index, item] of evidence.entries()) {
      if (!evidenceIds.includes(item.id)) continue;
      const link = element('a', `Source ${item.citation.sourceId}`);
      link.href = `#${sourceId(index)}`;
      link.addEventListener('click', () => {
        const target = $(sourceId(index));
        target.open = true;
        target.querySelector('summary').focus({ preventScroll: true });
      });
      if (links.childElementCount) links.append(' · ');
      links.append(link);
    }
    if (links.childElementCount) row.append(links);
    return row;
  }));
  $('disagreement').textContent = court.disagreement;
  $('challenges').replaceChildren(...court.challenges.map((challenge) =>
    element('p', `${challenge.by} → ${challenge.to}. ${challenge.question} ${challenge.answer}`)));
  $('judge').textContent = fresh ? `Model ruling (${model.judge.verdict}). ${model.judge.reasoning} Uncertainty: ${model.judge.uncertainty} The deterministic move was ${points(court.judge.appliedMoveBps)}.`
    : `${court.judge.reason} Applied move ${points(court.judge.appliedMoveBps)}.`;
  $('arithmetic').textContent = court.judge.arithmetic;
  $('uncertainty').textContent = court.judge.uncertainty;
}

function drawPortfolio(portfolio, policy) {
  $('mark-note').textContent = `Long-only targets. ${portfolio.markConvention ?? 'Cutoff reference marks. Targets are unfilled.'}`;
  const rows = portfolio.weights.map(({ assetId, sector, targetBps, referenceMark }) =>
    [assetId, sector ?? 'Unknown', pct(targetBps), referenceMark?.close ?? 'Missing']);
  $('paper').replaceChildren(table(['Asset', 'Sector', 'Target', 'Ref. mark'], [...rows, ['Cash', '—', pct(portfolio.cashBps), '—']]));
  const sectors = Object.entries(portfolio.sectorExposures).map(([sector, bps]) => `${sector} ${pct(bps)}`).join(' · ');
  const worstIssuer = Math.max(0, ...portfolio.weights.map(({ targetBps }) => targetBps));
  const drawdown = portfolio.drawdown.known ? `${pct(portfolio.drawdown.drawdownBps)} observed` : 'Unavailable';
  $('constraints').replaceChildren(table(['Control', 'Observed', 'Limit'], [
    ['Largest issuer', pct(worstIssuer), pct(policy.issuerCapBps)],
    ['Sectors', sectors || 'No sector exposure', pct(policy.sectorCapBps)],
    ['Gross', pct(portfolio.grossBps), pct(policy.grossCapBps)],
    ['Drawdown', `${drawdown} · ${portfolio.drawdown.triggered ? 'Triggered' : portfolio.drawdown.known ? 'Clear' : 'Cash only'}`, pct(policy.drawdownTriggerBps)],
  ]));
  $('worst').textContent = `Worst scenario loss ${pct(portfolio.worstLossBps)} · Ceiling ${pct(policy.stressCeilingBps)} · All checks passed`;
  const { basketSize, equalTargetBps, preStressGrossBps, limitingScenarios, stressRetainedFraction } = portfolio.allocation;
  const requests = equalTargetBps === null ? 'The desk started with the supplied requests.'
    : `The desk split the ${pct(policy.grossCapBps)} gross budget across ${basketSize} names, requesting ${pct(equalTargetBps)} each.`;
  const scaling = stressRetainedFraction < 1
    ? `${limitingScenarios.join(' and ')} implied ${pct(portfolio.worstPreScaleLossBps)} loss against a ${pct(policy.stressCeilingBps)} ceiling. The desk kept ${pct(stressRetainedFraction * 10000)} of each capped weight and rounded down to whole basis points.`
    : `The ${pct(portfolio.worstPreScaleLossBps)} worst loss was within the ${pct(policy.stressCeilingBps)} ceiling, so stress required no further reduction.`;
  $('allocation-explanation').textContent = `${requests} Eligibility and exposure limits left ${pct(preStressGrossBps)} gross before stress. ${scaling} The final book is ${pct(portfolio.grossBps)} gross with ${pct(portfolio.cashBps)} in cash.`;
  $('stress').replaceChildren(table(['Scenario', 'Shock', 'Loss'], portfolio.stress.map(({ label, shockBps, lossBps }) =>
    [label, pct(-shockBps), pct(lossBps)])));
}

function drawResult(receipt) {
  const same = JSON.stringify(receipt.before.orderedWeights) === JSON.stringify(receipt.after.orderedWeights);
  $('comparison').hidden = false;
  $('result-heading').textContent = reasons[receipt.reason];
  $('result-heading').dataset.accepted = receipt.accepted;
  const interpretation = receipt.interpretation.message ?? '';
  const linked = receipt.input.clarifies ? 'Separate clarification. The original paste remains rejected. ' : '';
  $('result-summary').textContent = `${linked}${interpretation ? `${interpretation} ` : ''}Forecast ${pct(receipt.before.probabilityBps)} → ${pct(receipt.after.probabilityBps)} (${points(receipt.after.probabilityBps - receipt.before.probabilityBps)}). ${same ? 'Ordered weights unchanged.' : 'Ordered weights updated.'}`;
  const { analyst, model, optimizer } = receipt.executions;
  const verification = receipt.verificationExecutions.filter(({ attempted }) => attempted).length;
  const fresh = receipt.verificationExecutions.filter(({ status }) => status === 'fresh').length;
  $('result-executions').textContent = `Deterministic checks reviewed ${receipt.processing.evidenceCandidatesChecked} candidate passage(s). ${analyst} rule-based panel(s) · ${optimizer} sizing pass(es) · ${model} decision model call(s) · ${verification} verification-only attempt(s), ${fresh} fresh.`;
  $('clarify-rejected').hidden = session.mode !== 'market' || receipt.accepted || receipt.input.kind !== 'free-text';
  $('weight-comparison').replaceChildren(table(['Asset', 'Before', 'After'], receipt.before.orderedWeights.map(([id, bps], i) =>
    [id, pct(bps), pct(receipt.after.orderedWeights[i][1])])));
  $('result-citation').replaceChildren();
  if (receipt.verification) {
    const { citation, effect, checks } = receipt.verification;
    $('result-citation').append(element('p', `Rule ${effect.rule}. ${effect.description}`), displayCitation(citation, effect.description, checks));
  }
  if (receipt.contradiction) {
    const { citation, checks } = receipt.contradiction;
    const passage = displayCitation(citation, 'This eligible source supports a different range for the same issuer, fiscal period, metric and units.', checks);
    passage.open = true;
    $('result-citation').append(passage);
  }
}

function drawBenchmarkRefresh() {
  const result = session.benchmarkRefresh;
  $('refresh-market-status').textContent = !result ? '' : result.status === 'refreshed'
    ? `Downloaded ${result.rows} historical rows through ${result.latestCloseDate} at ${utc(result.retrievedAt)}. Open a fresh replay to use the download.`
    : `Last refresh failed at ${utc(result.attemptedAt)}. ${result.reason} The active inputs were preserved.`;
}

function drawMarket() {
  const research = session.original.research;
  $('market-sources').hidden = !research;
  if (!research) return;
  const details = $('market-details');
  const { windows } = session.original.decision.baseline;
  $('market-summary').textContent = research.benchmark.retrievedAt
    ? `Historical benchmark download used by this replay · ${utc(research.benchmark.retrievedAt)}. ${research.statementRefresh}`
    : `No benchmark download is in use. ${research.statementRefresh}`;
  drawBenchmarkRefresh();
  const sources = [research.stock, research.benchmark].map(({ source, status, latestCloseDate, retrievedAt, reason }) => {
    const row = element('p', `${status}${latestCloseDate ? ` through ${latestCloseDate}` : ''}${retrievedAt ? ` · ${utc(retrievedAt)}` : ''}${reason ? ` · ${reason}` : ''} · `);
    const link = element('a', source.includes('downstox') ? 'Downstox benchmark closes' : 'MarketScreen INFY closes');
    link.href = source;
    link.target = '_blank';
    link.rel = 'noreferrer';
    row.append(link);
    return row;
  });
  details.replaceChildren(...sources, element('p', research.pricePolicy), element('p', research.samplePolicy), element('p', research.statementRefresh));
  if (windows.length) details.append(table(['Start', 'End', 'Outperformed'], windows.map(({ start, end, outcome }) => [start, end, outcome ? 'Yes' : 'No'])));
}

function render() {
  drawForecast(session.current, session.original.decision);
  drawCourt(session.current);
  drawPortfolio(session.current.portfolio, session.original.policy);
  drawMarket();
  $('runtime-mode').textContent = session.current.court.modelCourt?.status === 'fresh'
    ? (courtWasRestored ? 'Saved issuance selections · Deterministic arithmetic' : 'Fresh local model selections · Deterministic arithmetic')
    : session.mode === 'market' ? 'Deterministic replay' : 'Deterministic rules · No live model';
  $('receipt-id').textContent = `Original ${session.original.decision.id.slice(0, 12)} · Current ${session.current.id.slice(0, 12)}`;
  const { analyst, model, optimizer } = session.counters;
  const verification = session.history.flatMap(({ verificationExecutions }) => verificationExecutions).filter(({ attempted }) => attempted).length;
  $('session-executions').textContent = `Session executions including original · Rule-based panels ${analyst} · Decision model calls ${model} · Verification-only attempts ${verification} · Paper sizing ${optimizer}`;
  $('review-count').textContent = session.history.length;
  $('download-history').disabled = session.history.length === 0;
  $('review-history').replaceChildren(...session.history.map((receipt) => {
    const row = element('li');
    const view = element('button', `Review ${receipt.sequence} · ${reasons[receipt.reason]}`, 'secondary');
    view.type = 'button';
    view.addEventListener('click', () => {
      latest = receipt;
      drawResult(receipt);
      $('comparison').scrollIntoView();
    });
    row.append(view);
    return row;
  }));
  $('rejection-count').textContent = session.rejections.length;
  $('download-rejections').disabled = session.rejections.length === 0;
  $('rejections').replaceChildren(...session.rejections.map((review) =>
    element('li', `${reasons[review.reason]}. ${review.input.text}`)));
}

async function api(path, body) {
  const response = await fetch(path, body === undefined ? undefined : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

function download(name, value) {
  const url = URL.createObjectURL(new Blob([`${JSON.stringify(value, null, 2)}\n`], { type: 'application/json' }));
  const link = element('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function startReview(request) {
  session = await api('/api/session', request);
  courtWasRestored = Boolean(request.resume || request.resetSessionId === session.id);
  try {
    sessionStorage.setItem(storageKey, JSON.stringify(session.reference));
  } catch {
    $('persistence-note').textContent = 'Browser session storage is unavailable. Save receipts before leaving or refreshing this page.';
  }
  latest = session.history.at(-1);
  $('feed-form').reset();
  $('clarification-form').reset();
  linkClarification();
  $('comparison').hidden = true;
  $('notice').textContent = '';
  $('example').replaceChildren(new Option('Choose an example', ''), ...Object.keys(session.examples).map((key) => new Option(labels[key] ?? key, key)));
  $('diagnostics').hidden = session.original.dataMode !== 'synthetic fixture';
  const market = session.mode === 'market';
  $('data-mode').textContent = market ? session.original.dataMode : 'Synthetic fixture · Engineering demonstration';
  $('clarification-form').hidden = !market;
  $('review-inputs').classList.toggle('market', market);
  $('reset-review').textContent = market ? 'Reset this review' : 'Start new review';
  $('switch-mode').textContent = session.mode === 'market' ? 'Open synthetic fixture' : 'Open Infosys market replay';
  render();
  if (latest) drawResult(latest);
  $('app-status').textContent = '';
  $('recover-review').hidden = true;
  $('desk').hidden = false;
}

async function restoreReview() {
  try {
    let saved;
    try {
      saved = sessionStorage.getItem(storageKey);
    } catch {
      throw new Error('Browser session storage is unavailable.');
    }
    let reference;
    try {
      reference = saved === null ? null : JSON.parse(saved);
    } catch {
      throw new Error('The saved review reference could not be read.');
    }
    await startReview(saved === null ? {} : { resume: reference });
  } catch (error) {
    $('app-status').textContent = `${error.message} Start a new baseline review to continue.`;
    $('recover-review').hidden = false;
  }
}

async function withBusy(action) {
  const controls = ['rerun', 'reset-review', 'recover-review', 'switch-mode', 'submit-guidance', 'reopen-market'];
  controls.forEach((id) => { $(id).disabled = true; });
  try {
    await action();
  } catch (error) {
    ($('desk').hidden ? $('app-status') : $('notice')).textContent = error.message;
  } finally {
    controls.forEach((id) => { $(id).disabled = false; });
  }
}

function linkClarification(receipt) {
  clarifyingId = receipt?.id;
  $('clarification-note').hidden = !receipt;
  $('clear-clarification').hidden = !receipt;
  $('clarification-note').textContent = receipt
    ? `Review ${receipt.sequence} remains rejected. Enter only the separate claim you intend to submit. Original paste: ${receipt.input.text}` : '';
}

async function submitReview(input) {
  $('notice').textContent = 'Checking independent evidence…';
  const { receipt, ...state } = await api('/api/rerun', { sessionId: session.id, ...input });
  session = { ...session, ...state };
  latest = receipt;
  render();
  drawResult(receipt);
  $('notice').textContent = '';
}

$('example').addEventListener('change', (event) => {
  if (event.target.value) $('feed').value = session.examples[event.target.value];
});
$('feed-form').addEventListener('submit', (event) => {
  event.preventDefault();
  withBusy(() => submitReview({ text: $('feed').value }));
});
$('reset-review').addEventListener('click', () => withBusy(() => startReview({ resetSessionId: session.id })));
$('recover-review').addEventListener('click', () => withBusy(() => startReview({})));
$('switch-mode').addEventListener('click', () => withBusy(async () => {
  $('notice').textContent = 'Opening a new review…';
  $('refresh-market-status').textContent = '';
  await startReview({ mode: session.mode === 'market' ? 'synthetic' : 'market' });
}));
$('clarification-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const guidance = { assetId: $('guidance-issuer').value.trim().toUpperCase(), fiscalPeriod: $('guidance-period').value.trim().toUpperCase(),
    metric: $('guidance-metric').value, units: $('guidance-units').value, lower: $('guidance-low').valueAsNumber,
    upper: $('guidance-high').valueAsNumber, affirmative: $('guidance-confirm').checked };
  withBusy(async () => {
    await submitReview({ guidance, ...(clarifyingId ? { clarifies: clarifyingId } : {}) });
    $('clarification-form').reset();
    linkClarification();
  });
});
$('clarify-rejected').addEventListener('click', () => {
  $('clarification-form').reset();
  linkClarification(latest);
  $('guidance-issuer').focus();
});
$('clear-clarification').addEventListener('click', () => linkClarification());
$('reopen-market').addEventListener('click', () => withBusy(() => startReview({ mode: 'market' })));
$('refresh-market').addEventListener('click', async () => {
  $('refresh-market').disabled = true;
  $('refresh-market-status').textContent = 'Checking the public benchmark dataset…';
  try {
    const result = await api('/api/market-refresh', {});
    session.benchmarkRefresh = result;
    drawBenchmarkRefresh();
  } catch (error) {
    $('refresh-market-status').textContent = error.message;
  } finally {
    $('refresh-market').disabled = false;
  }
});
$('download-original').addEventListener('click', () => download('original-decision.json', session.original));
$('download-rerun').addEventListener('click', () => download(`${latest.type}-${latest.sequence}.json`, latest));
$('download-rejections').addEventListener('click', () => download('rejection-log.json', session.rejections));
$('download-history').addEventListener('click', () => download('review-history.json', session.history));
$('diagnostics').addEventListener('toggle', async () => {
  if (!$('diagnostics').open || $('diagnostics-content').childElementCount) return;
  try {
    const { citation, cutoff, risk } = await api('/api/fixture-checks');
    const lines = [
      `T05 · ${citation.structural.valid ? 'Valid anchor' : 'Invalid anchor'}. ${citation.wrong.reason}. ${citation.invalid.reason}.`,
      `T06 · Original and trimmed decisions ${cutoff.original === cutoff.physicallyTrimmed ? 'match' : 'differ'}. Excluded releases ${cutoff.asOf.excludedSourceIds.join(', ')}. Late labels ${cutoff.excludedLabelIds.join(', ')}. Late marks ${cutoff.asOf.excludedMarkCount}.`,
      `T07 · Oversized targets at ${pct(Object.values(risk.targets)[0])} per issuer. Final gross ${pct(risk.clipped.grossBps)}, loss ${pct(risk.clipped.worstLossBps)}. Near-boundary rounded loss ${pct(risk.rounded.worstLossBps)}. Drawdown ${pct(risk.cashOnTrigger.drawdown.drawdownBps)} resulted in ${pct(risk.cashOnTrigger.weights.at(-1)[1])} cash.`,
    ];
    $('diagnostics-content').replaceChildren(...lines.map((line) => element('p', line)));
    const raw = element('details');
    raw.append(element('summary', 'Diagnostic values'), element('pre', JSON.stringify({ citation, cutoff, risk }, null, 2)));
    $('diagnostics-content').append(raw);
  } catch (error) {
    $('diagnostics-content').textContent = error.message;
  }
});

withBusy(restoreReview);
