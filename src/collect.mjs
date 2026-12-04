// Block0 Watch collector.
//   node src/collect.mjs [--hours 36] [--per-hour 8] [--sample 4] [--no-wallets]
// Backfills a sample of launches from the last --hours (spread evenly by hour), then keeps
// analysing every --sample'th new launch live. Results go to data/launches.json, merged with what's
// already there. With --sample 0 it does one backfill pass and exits (used by the hosted site's
// scheduled GitHub Actions run).
import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { analyzeLaunch, getSigs, PUMP_MINT_AUTHORITY, RPC_URL, rpcStats, sleep } from "./lib.mjs";

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? Number(args[i + 1]) : dflt;
};
const HOURS = opt("hours", 36);
const PER_HOUR = opt("per-hour", 8);
const SAMPLE = opt("sample", 4); // 0 = no live collection
const CHECK_WALLETS = !args.includes("--no-wallets");
const LIVE_DELAY_S = 25; // let blocks 0-2 settle before analysing a fresh launch
// The file keeps every launch: trimming old ones would drop the baseline and change the verdicts of
// past rounds. This cap is only a backstop (about 100 MB).
const MAX_LAUNCHES = 100000;

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const DATA = join(root, "data", "launches.json");

// ---------------------------------------------------------------- store
const store = { launches: new Map(), skipped: new Map(), startedAt: Math.floor(Date.now() / 1000) };
try {
  const prev = JSON.parse(await readFile(DATA, "utf8"));
  for (const l of prev.launches || []) store.launches.set(l.mint, l);
  for (const s of prev.skipped || []) store.skipped.set(s.mint, s);
  console.log(`loaded ${store.launches.size} launches from ${DATA}`);
} catch {
  /* first run */
}

let dirty = false, saving = false;
async function save() {
  if (!dirty || saving) return;
  saving = true;
  dirty = false;
  const launches = [...store.launches.values()].sort((a, b) => b.slot - a.slot).slice(0, MAX_LAUNCHES);
  const body = JSON.stringify({
    updatedAt: Math.floor(Date.now() / 1000),
    rpc: RPC_URL.includes("api.mainnet-beta.solana.com") ? "public" : "custom",
    config: { hours: HOURS, perHour: PER_HOUR, sample: SAMPLE, checkWallets: CHECK_WALLETS },
    skipped: [...store.skipped.values()],
    launches,
  });
  await mkdir(dirname(DATA), { recursive: true });
  await writeFile(DATA + ".tmp", body);
  await rename(DATA + ".tmp", DATA);
  saving = false;
}
setInterval(save, 4000);

async function analyse(sig, tag) {
  try {
    const r = await analyzeLaunch(sig, { checkWallets: CHECK_WALLETS });
    if (!r) return;
    if (r.skipped) store.skipped.set(r.mint, r);
    else store.launches.set(r.mint, r);
    dirty = true;
    if (!r.skipped) {
      const b = r.blocks;
      console.log(
        `[${tag}] ${new Date(r.time * 1000).toISOString().slice(5, 16)} ${r.symbol.padEnd(10).slice(0, 10)} dev ${r.devPct.toFixed(1).padStart(5)}%  ` +
          `b0 ${b[0].buyers}w ${b[0].pct.toFixed(1)}%  b1 ${b[1].buyers}w ${b[1].pct.toFixed(1)}%  b2 ${b[2].buyers}w  fee0 ${r.feeBps[0].max ?? "-"}  ` +
          `(${store.launches.size} total, ${rpcStats.calls} calls, ${rpcStats.retries} retries, tx ${rpcStats.rate("getTransaction")?.toFixed(1)}/s)`
      );
    }
  } catch (e) {
    console.warn(`[${tag}] ${sig.slice(0, 10)}… failed: ${e.message}`);
  }
}

// ---------------------------------------------------------------- live
async function live() {
  let lastSeen = (await getSigs(PUMP_MINT_AUTHORITY, { limit: 1 }))[0]?.signature;
  let counter = 0;
  const queue = [];
  console.log(`live: analysing 1 in ${SAMPLE} new launches`);
  (async function worker() {
    for (;;) {
      const job = queue.shift();
      if (!job) {
        await sleep(1000);
        continue;
      }
      const wait = job.time + LIVE_DELAY_S - Date.now() / 1000;
      if (wait > 0) await sleep(wait * 1000);
      await analyse(job.sig, "live");
    }
  })();
  for (;;) {
    await sleep(10_000);
    try {
      const fresh = await getSigs(PUMP_MINT_AUTHORITY, { limit: 500, until: lastSeen });
      if (!fresh.length) continue;
      lastSeen = fresh[0].signature;
      for (const s of fresh.reverse()) {
        if (s.err) continue;
        if (++counter % SAMPLE === 0) queue.push({ sig: s.signature, time: s.blockTime || Date.now() / 1000 });
      }
      while (queue.length > 40) queue.shift(); // fall behind gracefully rather than pile up
    } catch (e) {
      console.warn(`live poll failed: ${e.message}`);
    }
  }
}

// ---------------------------------------------------------------- backfill
async function backfill() {
  if (!HOURS || !PER_HOUR) return;
  const nowS = Math.floor(Date.now() / 1000);
  const start = nowS - HOURS * 3600;
  const buckets = new Map();
  let before, pages = 0;
  console.log(`backfill: listing launches from the last ${HOURS}h…`);
  for (;;) {
    const sigs = await getSigs(PUMP_MINT_AUTHORITY, before ? { before } : {});
    pages++;
    if (!sigs.length) break;
    for (const s of sigs) {
      if (s.err || !s.blockTime || s.blockTime < start) continue;
      const h = Math.floor(s.blockTime / 3600);
      if (!buckets.has(h)) buckets.set(h, []);
      buckets.get(h).push(s);
    }
    const oldest = sigs[sigs.length - 1];
    if (!oldest.blockTime || oldest.blockTime < start || sigs.length < 1000) break;
    before = oldest.signature;
    if (pages % 10 === 0) console.log(`  …${pages} pages, back to ${new Date(oldest.blockTime * 1000).toISOString()}`);
  }
  // Evenly spaced picks inside each hour, interleaved across hours so the dashboard fills evenly.
  const hours = [...buckets.keys()].sort((a, b) => b - a);
  const picks = hours.map((h) => {
    const arr = buckets.get(h);
    const step = arr.length / PER_HOUR;
    return Array.from({ length: Math.min(PER_HOUR, arr.length) }, (_, i) => arr[Math.floor(i * step + step / 2)]);
  });
  const done = new Set([...store.launches.values(), ...store.skipped.values()].map((l) => l.sig));
  const jobs = [];
  for (let i = 0; i < PER_HOUR; i++) for (const p of picks) if (p[i] && !done.has(p[i].signature)) jobs.push(p[i]);
  const total = [...buckets.values()].reduce((n, a) => n + a.length, 0);
  console.log(`backfill: ${total} launches seen in ${hours.length} hours (${pages} pages); analysing ${jobs.length}`);
  let i = 0;
  await Promise.all(
    [0, 1].map(async () => {
      while (i < jobs.length) await analyse(jobs[i++].signature, "backfill");
    })
  );
  console.log("backfill: done");
}

console.log(`Block0 Watch collector — RPC ${RPC_URL.includes("mainnet-beta") ? "public mainnet-beta (set RPC_URL for more throughput)" : "custom"}`);
if (SAMPLE > 0) await Promise.all([live(), backfill().then(save)]);
else {
  // --sample 0: one backfill pass, then save and exit (the hosted site's scheduled runs).
  await backfill();
  while (saving) await sleep(200);
  dirty = true;
  await save();
  console.log(`saved ${store.launches.size} launches`);
  process.exit(0);
}
