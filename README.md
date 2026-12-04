# Block0 Watch

Live at **[block0watch.xyz](https://block0watch.xyz)** (see [Hosting](#hosting-block0watchxyz)); verdicts posted on X at [@block0watch](https://x.com/block0watch).
Two tools that read pump.fun straight from the Solana chain:

- **Block0 scoreboard** (`/`): has pump.fun fixed Block0? From Dec 4, 2026 pump.fun charges a fee
  on every wallet except the dev's that buys a new coin in its creation block, where it says
  creators hide their own buying (rate 0% as of that day). The page gives a verdict against
  pump.fun's own stated goals, by rules published before the fee switched on, and under it the
  evidence: who buys launches in their first blocks, launch by launch.
- **Coin check** (`/check`): paste one coin and see, before buying, how its launch went, who holds
  it and who funded them, the creator's other coins, and where its fees go.

No dependencies: Node 18+ only.

```
node src/collect.mjs --hours 36 --per-hour 8 --sample 4   # backfill + live, writes data/launches.json
node src/server.mjs                                       # http://localhost:4177 and /check
```

The coin check works without the collector. With it running, the check reuses the sampled launch
data and can say when a coin's early buyers also sniped other launches.

Collector options:

| flag | default | meaning |
|---|---|---|
| `--hours` | 36 | how far back to backfill (0 = skip backfill) |
| `--per-hour` | 8 | launches sampled per hour in the backfill |
| `--sample` | 4 | analyse 1 in N new launches live (0 = no live collection: one backfill pass, then exit) |
| `--no-wallets` | off | skip the fresh-wallet / funder checks (about half the RPC calls) |

Environment: `RPC_URL` (e.g. a Helius or Triton endpoint) and `RPC_RPS` (requests per second;
default 6 on the public endpoint, 25 on a custom one). The public endpoint works but is slow and
rate-limits often; with a paid RPC you can run `--sample 1` and analyse every launch, and the coin
check can reach the launch of much busier coins.

## The scoreboard

The top of the home page answers "Has pump.fun fixed Block0?" by holding the fee to the goal
pump.fun's announcement gives for it: "more transparent dev holdings, less supply sniped at launch,
and fairer entries on new coins". "Non-dev" below means every wallet except the creation signer and
the designated creator (pump.fun's term; the dev wallet is exempt from the fee).

First, **is the fee switched on?** Non-dev trades in a launch's creation block pay more than the
normal 0.95% protocol fee, and more than the same coin's later trades, in two launches less than an
hour apart. The first of those is the switch-on time, and the extra over 0.95% is the Block0 rate.
Then, over the 7 days after each rate is first seen (a round, below), the three goals:

1. **Less supply sniped at launch.** The average share of a coin's supply bought by non-dev wallets
   in block 0 at least halves. (Supply, not the number of launches with a buyer: pump.fun says
   block-0 buying may go on at a cost.)
2. **More transparent dev holdings.** Of all launch buying (the dev wallet's buy plus non-dev buys
   in blocks 0–2), the share done outside the dev wallet falls by at least a quarter. Buying from
   the dev wallet doesn't count against pump.fun: that is the open route it asks creators to use.
3. **Fairer entries.** The average supply bought by non-dev wallets in blocks 0–2 falls by at least
   a quarter, so the buying didn't just wait a block. Pump.fun itself says wallets after block 0 are
   hard to tie to the dev and that fees on later blocks are being considered.

Each goal also shows context measures (launches with any non-dev buyer in block 0, launches where
the dev wallet buys 5%+, supply bought in blocks 1–2 alone), drawn muted and not scored.

The verdict is **Yes, it's working** (all three met), **Partly** (1 and 3 met, 2 missed),
**Moved, not fixed** (1 met, 3 missed) or **No** (1 missed). Before that it shows **Not yet** (fee
still 0%), **Too early to call** (round under 7 days) or **Not enough data yet** (baseline under
150 launches), and **Fee switched off** if the rate goes back to 0%. While a round runs, each goal
shows "On track so far" or "Off track so far".

**Rounds.** Pump.fun says the first rate is deliberately low and will change, so each Block0 rate
is its own round: its first 7 days, scored by the same rules against the same baseline. The headline
verdict is the latest round's, and every round keeps its own verdict in the rounds table (shown once
there are two or more), so a later "Yes" doesn't erase an earlier "No".

- Every launch with non-dev block-0 trades is a sample of the rate (its block-0 fee minus 0.95%). A
  new round starts when 3 samples in a row, less than 2 hours apart, differ from the current rate by
  more than 2 bps (0.02 percentage points). A lone odd sample is ignored. Before Dec 4 every sample
  was exactly 0.95%, so changes stand out cleanly.
- A round cut short by a rate change is scored on the days it had if that's at least 3 ("cut
  short"), and not scored if less ("too short to score").
- **Pools.** A rate that lasts less than 3 days is pooled with the rates after it until the pool
  covers 7 days from the first one's start; the pool is then scored as one round on every launch in
  those 7 days, so changing the rate often can't avoid a verdict. The table shows it as
  "2–6, pooled" with the range of rates. If a rate settles (lasts 3 days) before the pool's 7 days
  are up, the pool stops where that rate began and is scored on what it had (if at least 3 days), and
  the settled rate gets its own round. If it settles later, it is part of the pool and also gets its
  own round, so the two overlap. A pool that has reached 7 days never changes afterwards.
- A 0% rate is the fee switched off: shown, not scored, and it ends a pool where it begins. If the
  fee comes back on, that's a new round.
- The thresholds are in `criteria.json` under `rounds` (`changeBps`, `confirmLaunches`,
  `confirmHours`, `minDays`); `detectRounds()` in `verdict.mjs` applies them.

- **Baseline:** every sampled launch created before Dec 4, 2026, 00:00 UTC. **Window:** the 7 days
  from switch-on. Until switch-on, the page compares the baseline with everything since Dec 4: two
  periods without a fee, which shows how much the numbers move on their own.
- **The rules are data.** `public/criteria.json` holds every threshold and the wording, with a
  version number, publish date and a note of what changed. It also holds pump.fun's stated goal and
  a summary of what the announcement promised (who pays, the rate, later blocks, where the fees
  go), shown on the page with where each one is checked. Set `announcement.url` to link the
  announcement. Change the file only before the fee switches on, bumping the version and date;
  after switch-on it stays frozen, which is what makes the verdict credible.
- **Version history.** v1 (Dec 4) scored the number of launches sniped and counted a rise in big
  creator buys as failure. v2 (Dec 4, after pump.fun's announcement) scores supply instead, treats
  buying moved into the dev wallet as the fee working, as pump.fun intends, and gives each rate its
  own round, with short-lived rates pooled. Neither version has been published yet, so rounds and
  pools went into v2 rather than a v3.
- **One implementation.** `public/verdict.mjs` computes the verdict; the page imports it and the
  server uses the same file, so the two always agree. The verdict always uses every sampled launch:
  the Range and Coins filters change only the evidence section. Restart the server after editing it.
- **Sharing.** *Copy summary* copies a few sentences plus the page link; *Post on X* opens a post of
  of at most about 215 characters with the verdict, the block-0 supply numbers and, after a rate
  change, the round or pool.

`GET /api/verdict.json` returns the same verdict as JSON (CORS open), for bots, posts and
anyone checking the numbers:

| field | meaning |
|---|---|
| `state`, `level`, `title`, `text` | `no-data` / `not-yet` / `too-early` / `switched-off` / `yes` / `partly` / `moved` / `no`; the status level; the verdict in words |
| `round`, `rounds[]` | the round or pool the headline is about, and every round and pool: `n` and `nTo` (the rates it covers; equal for a single round), `pooled`, `rateBps` (null for a pool), `rates`, `start`, `end`, `windowEnd`, `days`, `status` (`running`, `done`, `cut-short`, `too-short`, `off`), `final`, `launches`, `state`, `level`, `title`, `supply0` |
| `rateHistory[]` | every Block0 rate seen, in order: `n`, `rateBps`, `start`, `sig`, `off`, `samples` |
| `rules[]` | `id` (`fee-on`, `less-sniped`, `transparent`, `fairer`), `goal`, `question`, `status` (`met`, `not-met`, `on-track`, `off-track`, `waiting`, `not-yet`, `off`), `answer`, and `metrics` (`base`, `now`, `target` in %, `kind` `max` or `context`, `digits`) |
| `activatedAt`, `activationSig`, `windowEnd`, `daysIn`, `complete` | when the fee was first seen (unix seconds, and the tx), and how far the current round has got |
| `baseline`, `current` | launch counts and time spans for the two periods compared; `current.label` and `current.word` name the period |
| `fee` | `block0Bps` (the Block0 rate charged now), `median3h` (median block-0 non-dev fee in the last 3 hours, bps) |
| `summary`, `short` | share text: a few sentences, and a post-length version |
| `criteria`, `dataUpdatedAt`, `sampled` | the rules' version and date, when the collector last wrote, and the sample rate |

## How the evidence section works

1. **Launch list.** Every pump.fun creation touches the mint authority
   `TSLvdd1pWpHVjahSpsvCXUbgwsL3JAcvokwaKt1eokM`, and trades don't, so its signature history is a
   complete, cheap list of launches (about 1,000 signatures per ~45 minutes).
2. **Early trades.** For each sampled launch: decode the `CreateEvent` (mint, creation signer,
   designated creator, Mayhem Mode flag), page the mint's signatures back to the creation tx, and
   decode pump.fun's `TradeEvent`s in slots 0–2 after creation. Trade events are emitted by the
   program itself, so buys through routers and terminals count too.
3. **Outside buyers.** Anyone except the creation signer and the designated creator (pump.fun
   exempts the creator from the Block0 fee), and except the Mayhem Mode agent (below).
4. **Wallet checks** (first 12 early buyers per launch): *fresh* = fewer than 10 txs before the
   buy; *funder* = fee payer of the wallet's first tx; *shared funder* = two or more early buyers
   of the same coin with the same funder; *dev-funded* = that funder is the creator. Heuristics.
5. **Fee.** Each `TradeEvent` carries the protocol fee in basis points (95 = 0.95% normally).
   Pump.fun's fee page says the Block0 fee is *added to the protocol fee*, so when it switches on,
   outside block-0 trades will show more than 95. The scoreboard and the evidence section detect this
   automatically and move their before/after split to the first time it's seen.

**Mayhem Mode agent.** Every Mayhem Mode coin mints an extra 1B tokens to
`BwWK17cbHxwWBKZkUYvzxLcNQ1YVyaFezduWbtm2de6s`, which then trades them at a 0 bps protocol fee
(seen in every Mayhem coin checked on Dec 4, 2026). It never bought in block 0 in the sample, but
it often trades in blocks 1–2, and counting it made the block-1/2 numbers and the fee comparison
wrong. It's excluded everywhere, and the data collected before this fix was corrected in place.

## How the coin check works

`GET /api/check?mint=<address>` streams server-sent events: `step` `{text}` while it works, then
`result` (the full report) or `fail` `{message}`. Results are cached for 3 minutes. The page at
`/check` accepts an address or a pump.fun / Solscan link, and `/check?mint=…` links straight to
a report (the evidence section's recent-launches table links each coin there).

What it reads, all on-chain:

- **Curve and fees.** The bonding curve account (progress, market cap, Mayhem flag, the coin's fee
  mode: creator fees, cashback or holder rewards, and any custom creator-fee rate), the pump fees
  program's sharing config (fee-split shareholders and whether the admin has given up control, i.e.
  the split is locked), and unclaimed fees in the creator vault.
- **Launch.** If the dashboard sampled the coin, its launch analysis is reused. Otherwise the check
  pages back up to 15,000 transactions (60,000 with `RPC_URL`) to the creation tx and runs the same
  analysis as the dashboard.
- **Repeat snipers.** Each early buyer is looked up in the dashboard's sample: wallets that bought
  other launches in their creation block are flagged, with links to those coins.
- **Holders.** Every token account of the mint via `getProgramAccounts` (owner and amount only),
  grouped by owner. The curve, PumpSwap pools, program accounts and the Mayhem agent are labelled
  and kept out of the top-10 share. Shares are of the tokens that exist (2B for Mayhem coins).
  The top unlabelled holders get the same fresh/funder check as early buyers, and holders plus early
  buyers with a shared funder are grouped into clusters.
- **Creator.** The creator's token accounts in both token programs; any mint whose bonding curve
  names them as creator is one of their coins, with its status (graduated, trading, near-empty).

Signals are graded OK, caution, warning or unknown, always with an icon and a label. Each one
says what it measured and has a stable id (`block0`, `top10`, `creator-stake`, …). They are
signals from public data, not advice.

**Check history.** Each check is saved in the browser (localStorage key `b0-checks`, the 50 most
recently viewed coins; nothing is sent anywhere). Checking a coin again shows a "Since you last
checked" card: signals that are new, changed level or cleared (matched by id), and the measures that
moved (market cap, curve progress, holders, top-10 share, creator stake, largest shared-funder
group, fee-split lock, the creator's coin count). The check page without a coin lists your recent
checks with their warning counts and a Check again button.

## Offensive coin names

Coin names and tickers are whatever the creator typed, and some are slurs. `src/names.mjs` checks
every name and ticker before it reaches a page: `/data/launches.json` and `/api/check` results are
served with a match blanked and flagged (`nameHidden` / `symbolHidden`), and the pages show the
address or ticker with a "name hidden" label instead. The data file on disk keeps the raw names.

- The blocklist targets slurs against protected groups, not general profanity. It's stored
  ROT13-encoded so the file doesn't display slurs; the header comment shows how to encode a new word.
- Names are normalized first: accents and zero-width characters stripped, fancy Unicode letters
  folded, Cyrillic look-alikes and leetspeak digits mapped to letters, repeated letters allowed.
- Long, unambiguous words match anywhere, even inside joined words. Short words, and words that
  start ordinary words in some language, match only as whole words, so a name like the Italian word
  for bassoon isn't hidden. The trade-off: those words written joined to another word get through.
- On the Dec 4 sample it hid 9 of about 600 names and no tickers. `matchedEntry(text)` returns which
  list entry matched (by index), for tuning the lists without printing the words.

## Files

- `src/lib.mjs`: rate-limited RPC, PDA derivation, account and event decoding, `analyzeLaunch()`
- `src/collect.mjs`: backfill and live loops, writes `data/launches.json`
- `src/check.mjs`: `checkCoin()`, the per-coin report
- `src/names.mjs`: the offensive-name filter applied to everything the server sends
- `src/server.mjs`: local server for `public/`, the data file, `/api/check`, `/api/verdict.json`,
  and `/api/status.json` (when the collector last wrote its data, for the top bar's freshness pill)
- `scripts/build-site.mjs`: builds the hosted site in `_site/` (see Hosting)
- `scripts/serve-site.mjs`: serves `_site/` locally the way GitHub Pages does, to check a build
- `.github/workflows/publish.yml`: the scheduled collect, save and publish job
- `public/app.css`, `public/app.js`: the shared look (light and dark, built on the chart palette's
  surfaces and inks), the theme toggle, the data-freshness indicator, the top bar's coin search
  (press `/` to focus it; pasting an address goes straight to the check), and the sticky filter bar
- `public/criteria.json`: the scoreboard's published rules and thresholds
- `public/verdict.mjs`: `computeVerdict()` and fee switch-on detection, shared by the page and the server
- `public/index.html`: the scoreboard and the evidence under it (vanilla JS + SVG, no build step)
- `public/check.html`: the coin check page, with the check history

## Hosting (block0watch.xyz)

The site is static files on GitHub Pages, rebuilt every 30 minutes by GitHub Actions
(`.github/workflows/publish.yml`):

1. Fetch the data so far from the `data` branch (`launches.json`, one launch per line).
2. Sample the last 3 hours of launches: `node src/collect.mjs --hours 3 --per-hour 30 --sample 0`
   (one pass, then exit; already-sampled launches are skipped).
3. Build the site with `node scripts/build-site.mjs`: `public/` plus `data/launches.json` (names
   blanked as on the local server), `api/verdict.json`, `api/status.json` and `site.json`. The build
   refuses data with fewer launches than before.
4. Commit the new data to the `data` branch. Its history is a public record of every update, so
   anyone can check the data behind a verdict wasn't rewritten.
5. Publish `_site/` to Pages.

A push to `main` republishes with the data as it is, without sampling. Scheduled runs can start
late when GitHub is busy. Optional settings in the repo under Settings → Secrets and variables →
Actions: the secret `RPC_URL` (a faster Solana RPC for the collector) and the variable `PER_HOUR`
(launches sampled per hour, default 30). To check a build locally:
`node scripts/build-site.mjs && node scripts/serve-site.mjs` (http://localhost:4178).

**The coin check isn't on the hosted site yet.** It needs a server or an RPC that answers browsers.
Solana's public RPC refuses browser requests, and free keyless ones lack the history and the
holder lookups it needs. On block0watch.xyz the check page says so and links the coin on Solscan;
it still works locally with `node src/server.mjs`.

**DNS** (the domain's DNS is at Porkbun). Delete Porkbun's default parking records first (the
ALIAS or A records on the root, and the `www` and `*` CNAMEs pointing at `pixie.porkbun.com`), then
add:

| type | host | answer |
|---|---|---|
| A | (blank, the root) | `185.199.108.153` |
| A | (blank) | `185.199.109.153` |
| A | (blank) | `185.199.110.153` |
| A | (blank) | `185.199.111.153` |
| AAAA | (blank) | `2606:50c0:8000::153` |
| AAAA | (blank) | `2606:50c0:8001::153` |
| AAAA | (blank) | `2606:50c0:8002::153` |
| AAAA | (blank) | `2606:50c0:8003::153` |
| CNAME | `www` | `000kuin.github.io` |
| TXT | `_github-pages-challenge-000kuin` | the code GitHub shows when you verify the domain |

For the TXT record: GitHub → your profile Settings → Pages → Add a domain → `block0watch.xyz`.
GitHub shows the exact record; add it, then click Verify. Verifying stops anyone else's GitHub Pages
site from claiming the domain. Don't add a wildcard (`*`) record. In the repo, Settings → Pages has
the custom domain `block0watch.xyz`. Once DNS resolves, GitHub issues the HTTPS certificate
(minutes to a few hours); then tick **Enforce HTTPS** there.

## Known limits

- The verdict is only as good as the sample and the baseline. The baseline is every sampled launch
  before Dec 4 (185 launches from Dec 3, 01:37 UTC in this prototype), and the collector samples
  about 1 in 6 live launches. A longer backfill before switch-on, or a paid RPC with `--sample 1`,
  makes it much firmer.
- The thresholds in `criteria.json` (halve, a quarter, 7 days) are judgement calls. Review them, and
  publish the version you stand behind, before the fee switches on.
- Rounds read the rate from launches that had non-dev buying in block 0. If the fee works and that
  buying nearly stops, rate changes become slower to confirm, though the three samples needed still
  come in a few hours at today's sample rate.
- A pool mixes rates, so its verdict says how the fee did while the rate kept changing, not how any
  one rate did. Pools can still go unscored in one case: a run of short rates under 3 days in total
  followed by a rate that settles. Nothing is lost there, since the settled rate gets its own round.
- Switching the fee off ends a pool. A fee switched off and on every couple of days would never get
  a verdict, but each switch-off is the headline ("Fee switched off") while it lasts.
- The data file keeps every sampled launch, so it grows by roughly 1 MB a day on the hosted site,
  and the scoreboard downloads all of it (compressed in transit, and only when it has changed).
  Trimming old launches would drop the baseline and change past rounds' verdicts.
- Each round is scored on its first 7 days only. A rate that stays in place for weeks isn't
  re-scored later.
- Where the Block0 fees go (half to ecosystem growth, half to PUMP buybacks and burns, per the
  announcement) isn't tracked.
- Wallets linked to the dev by funding (dev-funded, shared funder) show up in only about 1% of
  launches with this sample's heuristics, too few to score; transparency is measured by where the
  buying happens instead.
- Switch-on detection relies on the Block0 fee showing up in `TradeEvent`'s protocol fee, as
  pump.fun's fee page describes. If it's charged some other way, rule 1 won't fire.

- Event and account layouts are decoded at fixed offsets (verified against mainnet on Dec 4,
  2026). If pump.fun changes `TradeEvent`, `CreateEvent`, the bonding curve or the sharing config,
  `lib.mjs` needs updating.
- Dashboard: coins with more than ~12k transactions are skipped (paging back costs too much);
  they're counted in the status line. Custom-pair coins (USDC, tokenized stocks) are included for
  supply percentages, but their SOL amounts are recorded as 0. About 8 launches an hour are sampled
  in the backfill, so hourly numbers are noisy.
- Coin check on the public RPC: checks took from under a second (coins the dashboard sampled) to
  about 35 s in testing. Coins busier than 15,000
  transactions (most graduated coins) show no launch analysis; set `RPC_URL` for those.
- Creator history only finds coins whose token account the creator still has. Creators who close
  their accounts after selling look cleaner than they are.
- Repeat-sniper matching only sees the dashboard's sample (one in a few launches), so a clean result
  there doesn't mean the wallets never sniped.
- The name filter is a starting list. It will miss slurs it doesn't list and new spellings; add
  them to `names.mjs`.
- Check history lives in one browser. Clearing site data, or another browser or device, starts empty.
- "Fresh", "shared funder" and "dev-funded" are heuristics: exchanges and shared services can fund
  unrelated wallets, and a careful bundler can fund each wallet differently.
