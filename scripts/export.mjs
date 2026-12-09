import { mkdirSync, writeFileSync } from 'node:fs';
import { loadFixture, readPolicy } from '../src/data.mjs';
import { createDesk } from '../src/desk.mjs';
import { resolveQuestion } from '../src/forecast.mjs';
import { orderedWeights } from '../src/portfolio.mjs';

const input = loadFixture();
const policy = readPolicy();
const desk = createDesk(input, policy);
const { original } = desk;
const { decision } = original;
const root = new URL('../', import.meta.url);
const write = (path, value) => writeFileSync(new URL(path, root), `${JSON.stringify(value, null, 2)}\n`);

mkdirSync(new URL('receipts/', root), { recursive: true });
const forecast = {
  decisionId: decision.id, dataMode: original.dataMode, runtime: original.runtime,
  question: decision.question, outcome: resolveQuestion(decision.question, input.dataset.marks),
  baselineProbability: decision.baseline.probabilityBps / 10000, probability: decision.court.probabilityBps / 10000,
  baseline: decision.baseline, adjudication: decision.court.judge, sources: decision.evidence,
};
write('forecasts.json', [forecast]);
write('paper-portfolio.json', {
  decisionId: decision.id, dataMode: original.dataMode, runtime: original.runtime,
  cutoff: decision.question.cutoff, policy, orderedWeightsBps: orderedWeights(decision.portfolio),
  portfolio: decision.portfolio,
});
write('receipts/original-decision.json', original);
write('receipts/forecast-rerun.json', desk.rerun(input.examples.material));
write('receipts/portfolio-rerun.json', desk.rerun(input.examples.portfolio));
desk.rerun(input.examples.unsupported);
desk.rerun(input.examples.irrelevant);
desk.rerun(input.examples.embedded);
write('receipts/rejected-items.json', desk.rejections);
console.log(`Exported the original decision ${decision.id} and distinct fixture review receipts.`);
