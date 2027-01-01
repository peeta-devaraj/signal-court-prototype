> [!NOTE]
> **Archived early prototype.** The finished version is [signal-court](https://github.com/peeta-devaraj/signal-court).

# Signal Court

Signal Court is a local market-research prototype for examining a forecast, its sources and its paper risk limits. It keeps the original decision and records every review separately, so a claim can be investigated without altering a decision when the evidence is missing or contradictory.

The default **synthetic engineering demonstration** runs offline. The optional **Infosys historical replay** reconstructs an October 2026 case after its outcome window. It uses separately obtained historical closes and filing excerpts. The replay probabilities are scenario outputs, with no prospective forecast track record.

## Start with the offline demonstration

Use Node.js 22 or newer. There are no runtime package dependencies.

```powershell
node server.mjs
```

Open [Signal Court](http://127.0.0.1:4173/). The initial synthetic probability is 60%. Select **Verified forecast shock** and review it. The independently supported item moves the synthetic forecast to 57% with identical ordered weights. Try **Unsupported cancellation rumor** to see the separate rejection and preservation checks. **Reset this review** in market mode or **Start new review** in synthetic mode restores the active case’s original decision.

```powershell
node --test
node scripts/export.mjs
```

`node scripts/export.mjs` reproduces the synthetic forecast, paper portfolio and review receipts. It uses the default checked-in risk policy. The browser can also download the current review, original decision or complete review history. An optional Chrome regression uses Playwright. Point `SC_PLAYWRIGHT_MODULE` at a local Playwright package and `SC_CHROME_EXE` at an installed Chromium executable if needed, then run `node scripts/browser-check.mjs`. By default the runner starts a fresh loopback app. Set `SC_BROWSER_URL` to the URL above to test an already running preview.

## Enable the private historical replay

1. Supply permitted INFY closing data in `.sc02-local/infy-closes.csv`, or set `SC02_STOCK_CSV` to a private file. Use the [MarketScreen INFY raw download](https://marketscreen.in/data/ohlcv/INFY/) and the columns `date,series,isin,close`. The adapter selects `EQ` rows for `INE009A01021`. The replay grid uses March 12, April 9, May 7, June 4, July 2, July 30, August 27, September 24 and October 22, 2026. November 19 is the resolution endpoint, outside the prior. A `# Observed UTC:` header can record when the source was captured.
2. Prepare `.sc02-local/infosys-filings.json`, or point `SC03_FILINGS_JSON` to a private file. Review the [Q1 EDGAR exhibit](https://www.sec.gov/Archives/edgar/data/1067491/000106749126000034/exv99w02.htm) and [Q2 EDGAR exhibit](https://www.sec.gov/Archives/edgar/data/1067491/000106749126000044/exv99w01.htm). Use JSON fields `version` set to `1`, `retrievedAt` set to the actual UTC capture timestamp, and arrays `q1` and `q2`. In `q1`, copy the exact single line or sentence beginning “TCV of large deal wins” and the exact guidance row beginning “Revenue growth of”. In `q2`, copy the exact constant-currency revenue-growth and operating-margin guidance rows. Each array must have two excerpt strings without leading bullets or line breaks. The adapter binds them to known filings and the replay’s release times. Only import evidence you verified independently and have permission to use. A local import represents the operator’s provenance review, never evidence supplied by the feed form.
3. Select **Open Infosys market replay**, then **Refresh benchmark source**. This downloads a fresh copy of [Downstox’s historical NIFTY 50 closes](https://downstox.com/fii-dii) into an ignored local cache. Select **Open fresh replay** to use the latest download or new imports. The screen shows the download used in the current replay and the most recent refresh attempt. Reset keeps the current replay’s original inputs. Missing or invalid sources are labeled, and an incomplete price sample uses the stated unvalidated fallback. The replay cannot verify an item that lacks an independent imported passage.
4. Use the visible **Structured guidance** form to specify an issuer, fiscal period, metric, units and both bounds. Copy the disclosed range from the actual source. A paste that cannot be interpreted remains rejected. The clarification action opens a blank structured form. Explicit confirmation sends a separate linked review, preserving the original rejection verbatim.

### Optional local model

Ollama is optional. SC-02 and SC-03 developer tests used the previously installed `smollm2:135m-instruct-q4_K_M` model on Ollama 0.33.2. To enable it, use an existing copy of that model and start Ollama bound to `127.0.0.1:11434` with cloud features disabled. For a foreground Ollama process, set `$env:OLLAMA_HOST = '127.0.0.1:11434'` and `$env:OLLAMA_NO_CLOUD = '1'` before `ollama serve` in a separate terminal. Then launch the desk:

```powershell
$env:SC02_MODEL = 'smollm2:135m-instruct-q4_K_M'
node server.mjs
```

Three separate local calls select bounded interpretations, cited claims and uncertainties. A fourth selects a judge ruling. The application supplies the choices and computes the probability with deterministic rules. An ambiguous paste may invoke a separate verification-only interpretation call. This call cannot supply independent evidence or authorize a risk change. The UI and receipts distinguish fresh selections, saved selections, attempted verification, decision-model calls and deterministic processing. Unavailable or invalid inference falls back explicitly to deterministic processing.

## Architecture and methodology

- The loopback Node server serves the browser and holds the active review. The browser stores a version-bound reference in session storage. A refresh can restore the same decision, counters and receipts while the local desk remains available. A restart or eviction expires the reference.
- The evidence gate reconstructs Unicode code-point spans from canonical passages. It checks source eligibility, issuer, fiscal period, units, lower and upper bounds and relevant dates before applying materiality. A contradiction links to an eligible passage supporting the conflicting range. The paste and the model cannot create independent sources.
- The replay compares INFY EQ with the NIFTY 50 price index from the October 22 close to the November 19, 2026 close. The information cutoff is October 23 at 06:30 IST. The 28 days are calendar days, with exchange holidays rolling to the following session. A tie resolves No and missing paired closes leave resolution open. The case compares price returns without dividends. Split or bonus windows require verified adjustment or exclusion. Complete pre-cutoff pairs on the 28-day grid inform a Laplace-smoothed rate. Fewer than four pairs produce the unvalidated 50% fallback. The synthetic case instead uses its own earlier fixture outcomes and independently declared evidence rules.
- The paper policy keeps issuer, sector and gross caps at 20%, 40% and 80%, a 6% scenario loss ceiling and a 10% drawdown trigger. The historical replay stays in cash because a verified NAV path is unavailable, and the reviewed case never crossed its above-50% equity request threshold. These are target weights, with no assumed fills or historical performance. The synthetic case demonstrates nonzero stress-managed paper targets.

## Data rights and release scope

The clean publication candidate contains code, fictional fixtures and synthetic exports. It excludes raw market imports, saved issuer excerpts, real-replay receipts, test allegations about real companies, model weights, screenshots and host logs.

- MarketScreen documents that its stock downloads come from NSE final bhavcopy. Downstox grants reuse of its own compilation with attribution and reserves upstream rights. Keep imported prices, derived real outcomes and real review exports private unless the applicable rights explicitly cover sharing. [MarketScreen source](https://marketscreen.in/data/ohlcv/INFY/) · [Downstox licence](https://downstox.com/data) · [NSE terms](https://www.nseindia.in/static/nse-terms-of-use)
- The SEC states that public EDGAR filing content is reusable. This distribution still leaves the case excerpts to the operator’s reviewed import. Direct issuer and EDGAR retrieval was unavailable from the test host. Benchmark refresh pulls historical closes and never quotes real-time prices. [SEC reuse policy](https://www.sec.gov/about/webmaster-frequently-asked-questions#General) · [SEC access policy](https://www.sec.gov/search-filings/edgar-search-assistance/accessing-edgar-data)
- SmolLM2 is optional and has its own Apache 2.0 licence. The repository contains no model weights. OpenAI Codex implemented and developer-tested the project, including SC-03. [SmolLM2 licence](https://ollama.com/library/smollm2%3A135m-instruct-q4_K_M/blobs/58d1e17ffe51)

## Verification and limitations

The SC-03 engineering checkout passed 26 automated tests and 28 browser checkpoints across its synthetic, historical and structured-review suites. The publication candidate carries the offline synthetic regression suite. The earlier independent SC-02 audit recalculated the past-only replay baseline and verified four fresh bounded selections, exact rejection preservation and the cash-only book. It also found four faithful free-text rewrites that could not be interpreted. SC-03 adds explicit structured review and was tested by the developer. An independent re-audit of SC-03 remains outstanding.

The candidate is a Round 1 historical-replay prototype with an offline engineering demonstration. General-purpose verification, independent research by generative agents, forecasting calibration and validated portfolio performance remain unestablished. Automated live issuer retrieval and judge-facing rights for the complete real replay remain open. The final-round requirements include a working demo video, screenshots, deployed link, GitHub repository and data-source README. This local checkpoint has no hosted evaluation or final-round acceptance.

Research and education only. The desk gives no investment advice or promises of returns. The portfolio uses paper targets with no brokerage connection or real execution. Hypothetical stress losses are limited to the selected scenarios.

## Synthetic artifacts

- [Forecast export](forecasts.json) and [paper portfolio](paper-portfolio.json)
- [Original decision](receipts/original-decision.json), [forecast rerun](receipts/forecast-rerun.json), [portfolio rerun](receipts/portfolio-rerun.json) and [rejected items](receipts/rejected-items.json)
