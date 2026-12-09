import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';

const cacheRoot = new URL('../.sc02-local/', import.meta.url);
const cacheFile = new URL('nifty50.json', cacheRoot);
const stockFile = new URL('infy-closes.csv', cacheRoot);
export const stockSource = 'https://marketscreen.in/data/ohlcv/INFY/';
export const benchmarkSource = 'https://downstox.com/fii-dii';
const benchmarkFeed = 'https://downstox.com/api/fiidii/history.csv';
const dateSyntax = /^\d{4}-\d{2}-\d{2}$/u;
const closeSyntax = /^\d+(?:\.\d{1,2})?$/u;
const digest = (text) => createHash('sha256').update(text).digest('hex');
export const marketStart = '2026-10-22';
export const marketDeadline = '2026-11-19';
export const issuedAt = '2026-10-23T01:00:00Z';
export const comparisonKey = 'infy-nifty50-nse-28d-price';
const day = 86400000;

const asDay = (time) => new Date(time).toISOString().slice(0, 10);
const atClose = (date) => `${date}T15:30:00+05:30`;
const available = (date) => `${asDay(Date.parse(date) + day)}T00:00:00+05:30`;

function extractCloses(text, isStock) {
  const rows = text.split(/\r?\n/u).filter((line) => line.trim() && !line.startsWith('#'));
  const columns = rows.shift()?.toLowerCase().split(',').map((word) => word.trim()) ?? [];
  const dateColumn = columns.indexOf('date');
  const closeColumn = columns.indexOf(isStock ? 'close' : 'nifty_close');
  const series = columns.indexOf('series');
  const isin = columns.indexOf('isin');
  if (dateColumn < 0 || closeColumn < 0 || isStock && (series < 0 || isin < 0)) throw new Error('The closing-price headers do not match this adapter.');
  const prices = new Map();
  for (const line of rows) {
    const parts = line.split(',').map((word) => word.trim());
    if (isStock && (parts[series] !== 'EQ' || parts[isin] !== 'INE009A01021')) continue;
    const date = parts[dateColumn];
    const raw = parts[closeColumn];
    if (!dateSyntax.test(date) || !Number.isFinite(Date.parse(date)) || asDay(Date.parse(date)) !== date || !closeSyntax.test(raw)) continue;
    const close = Math.round(Number(raw) * 100);
    if (!Number.isSafeInteger(close) || close <= 0) continue;
    if (prices.has(date) && prices.get(date) !== close) throw new Error('Conflicting closes for a trading session.');
    prices.set(date, close);
  }
  if (!prices.size) throw new Error('No eligible closing prices.');
  return prices;
}

export async function refreshBenchmark(fetcher = fetch) {
  try {
    const response = await fetcher(benchmarkFeed, { redirect: 'error', signal: AbortSignal.timeout(10000) });
    if (!response.ok || Number(response.headers.get('content-length')) > 256000) throw new Error(`Provider response ${response.status}.`);
    const text = await response.text();
    if (text.length > 256000) throw new Error('Benchmark response exceeded size budget.');
    const prices = extractCloses(text, false);
    const summary = { status: 'refreshed', source: benchmarkSource, kind: 'Historical end-of-day closes',
      retrievedAt: new Date().toISOString(), latestCloseDate: [...prices.keys()].sort().at(-1), rows: prices.size, sha256: digest(text) };
    await mkdir(cacheRoot, { recursive: true });
    const temporary = new URL(`benchmark-${randomUUID()}.json`, cacheRoot);
    await writeFile(temporary, JSON.stringify({ summary, text }));
    await rename(temporary, cacheFile);
    return summary;
  } catch (error) {
    return { status: 'unavailable', source: benchmarkSource, reason: error.message, attemptedAt: new Date().toISOString() };
  }
}

export function completedWindows(stock, benchmark) {
  const sessions = [...benchmark.keys()].sort();
  const history = [];
  const excluded = [];
  const startGrid = Date.parse('2026-03-12');
  for (let time = startGrid; time < Date.parse(marketStart); time += 28 * day) {
    const first = sessions.find((date) => date >= asDay(time) && Date.parse(date) - time <= 7 * day);
    const last = sessions.find((date) => date >= asDay(time + 28 * day) && Date.parse(date) - time - 28 * day <= 7 * day);
    if (!first || !last || last > marketStart || Date.parse(available(last)) >= Date.parse(issuedAt)
      || !stock.has(first) || !stock.has(last)) {
      excluded.push({ scheduledStart: asDay(time), reason: 'Missing eligible paired closes before issue' });
      continue;
    }
    const outcome = Number(BigInt(stock.get(last)) * BigInt(benchmark.get(first)) > BigInt(stock.get(first)) * BigInt(benchmark.get(last)));
    history.push({ id: `${first}/${last}`, start: first, end: last, comparisonKey, outcome, resolvedAt: atClose(last), availableAt: available(last) });
  }
  return { history, excluded };
}

export async function marketPrices({ benchmarkPath = cacheFile, stockPath = process.env.SC02_STOCK_CSV ?? stockFile } = {}) {
  let benchmark = new Map();
  let stock = new Map();
  let benchmarkInfo = { status: 'missing', source: benchmarkSource, kind: 'Historical end-of-day closes' };
  let stockInfo = { status: 'missing', source: stockSource, kind: 'Historical end-of-day closes' };
  try {
    const { text, summary } = JSON.parse(await readFile(benchmarkPath, 'utf8'));
    if (summary.sha256 !== digest(text) || typeof summary.retrievedAt !== 'string' || !Number.isFinite(Date.parse(summary.retrievedAt))) {
      throw new Error('Invalid benchmark cache metadata.');
    }
    benchmark = extractCloses(text, false);
    benchmarkInfo = { ...benchmarkInfo, status: 'saved public download', retrievedAt: summary.retrievedAt,
      sha256: summary.sha256, rows: benchmark.size, latestCloseDate: [...benchmark.keys()].sort().at(-1) };
  } catch (error) { benchmarkInfo.reason = error.message.includes('ENOENT') ? 'Refresh the benchmark to obtain the public close series.' : 'Invalid local benchmark file.'; }
  try {
    const text = await readFile(stockPath, 'utf8');
    stock = extractCloses(text, true);
    const capturedAt = /^# Observed UTC: (.+)$/mu.exec(text)?.[1]?.trim();
    stockInfo = { ...stockInfo, status: 'local public-source import', sha256: digest(text), count: stock.size,
      latestCloseDate: [...stock.keys()].sort().at(-1), retrievedAt: Number.isFinite(Date.parse(capturedAt)) ? capturedAt : null };
  } catch (error) { stockInfo.reason = error.message.includes('ENOENT') ? 'The local INFY close import is missing.' : 'Invalid local INFY close import.'; }
  const { history, excluded } = completedWindows(stock, benchmark);
  const marks = stock.has(marketStart) ? [{ assetId: 'INFY', at: atClose(marketStart), availableAt: available(marketStart), close: stock.get(marketStart) }] : [];
  return { history, excluded, stockInfo, benchmarkInfo, marks };
}
