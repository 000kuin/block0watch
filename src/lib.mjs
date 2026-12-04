// Block0 Watch — shared helpers: rate-limited Solana RPC, pump.fun event decoding,
// and per-launch analysis of who bought in the first blocks.
import { createHash } from "node:crypto";

export const RPC_URL = process.env.RPC_URL || "https://api.mainnet-beta.solana.com";
// Requests per second. The public endpoint is strict; a paid RPC can go much higher.
const RPS = Number(process.env.RPC_RPS || (process.env.RPC_URL ? 25 : 6));

// Every pump.fun coin creation touches this mint-authority PDA, and ordinary trades don't,
// so its signature history is a cheap list of launches.
export const PUMP_MINT_AUTHORITY = "TSLvdd1pWpHVjahSpsvCXUbgwsL3JAcvokwaKt1eokM";
export const NORMAL_PROTOCOL_FEE_BPS = 95; // 0.95% per pump.fun/docs/fees (Nov 30, 2026)
// Holds the extra ~1B tokens minted for every Mayhem Mode coin and trades them (seen as the
// largest non-curve holder of every Mayhem coin checked on Dec 4, 2026). Not an outside buyer.
export const MAYHEM_AGENT = "BwWK17cbHxwWBKZkUYvzxLcNQ1YVyaFezduWbtm2de6s";
export const WINDOW = 2; // analyse blocks 0, 1 and 2 after creation

const TRADE_DISC = "bddb7fd34ee661ee"; // anchor event:TradeEvent
const CREATE_DISC = "1b72a94ddeeb6376"; // anchor event:CreateEvent
const DEFAULT_VIRTUAL_SOL = 30_000_000_000n; // SOL-paired curves start at 30 virtual SOL

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- RPC
// One limiter per method: endpoints rate-limit methods separately (the public one caps
// getTransaction much harder than getSignaturesForAddress). On a 429 the method pauses for the
// server's Retry-After and slows down; a run of successes speeds it back up.
const limiters = new Map();
function limiter(method) {
  let l = limiters.get(method);
  if (!l) limiters.set(method, (l = { rps: RPS, next: 0, pausedUntil: 0, ok: 0 }));
  return l;
}
async function throttle(l) {
  for (;;) {
    const now = Date.now();
    if (l.pausedUntil > now) {
      await sleep(l.pausedUntil - now);
      continue;
    }
    const wait = Math.max(0, l.next - now);
    l.next = Math.max(now, l.next) + 1000 / l.rps;
    if (wait) await sleep(wait);
    if (l.pausedUntil <= Date.now()) return;
  }
}

export const rpcStats = { calls: 0, retries: 0, rate: (m) => limiters.get(m)?.rps };

export async function rpc(method, params) {
  const l = limiter(method);
  for (let attempt = 0; attempt < 12; attempt++) {
    await throttle(l);
    rpcStats.calls++;
    let res;
    try {
      res = await fetch(RPC_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      rpcStats.retries++;
      await sleep(Math.min(30_000, 1000 * 2 ** attempt));
      continue;
    }
    if (res.status === 429 || res.status >= 500) {
      rpcStats.retries++;
      const ra = Number(res.headers.get("retry-after"));
      l.pausedUntil = Math.max(l.pausedUntil, Date.now() + (ra > 0 ? ra * 1000 : 2000));
      if (res.status === 429) l.rps = Math.max(0.3, l.rps * 0.7);
      l.ok = 0;
      continue;
    }
    if (++l.ok % 25 === 0) l.rps = Math.min(RPS, l.rps + 0.25);
    const j = await res.json();
    if (j.error) {
      // -32014/-32004: not available yet; worth a retry. Anything else is a real error.
      if ([-32004, -32014, -32016].includes(j.error.code)) {
        rpcStats.retries++;
        await sleep(2000 * (attempt + 1));
        continue;
      }
      throw new Error(`${method}: ${j.error.message}`);
    }
    return j.result;
  }
  throw new Error(`${method}: gave up after retries`);
}

export const getTx = (sig) =>
  rpc("getTransaction", [sig, { encoding: "json", maxSupportedTransactionVersion: 1, commitment: "confirmed" }]);

export const getSigs = (address, opts = {}) =>
  rpc("getSignaturesForAddress", [address, { limit: 1000, commitment: "confirmed", ...opts }]);

// Run fn over items with at most `n` in flight (the RPC throttle still applies).
export async function mapLimit(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) {
        const k = i++;
        out[k] = await fn(items[k], k);
      }
    })
  );
  return out;
}

export const getMultipleAccounts = (keys, encoding = "base64") =>
  rpc("getMultipleAccounts", [keys, { encoding, commitment: "confirmed" }]).then((r) => r.value);

// ---------------------------------------------------------------- addresses
export const PUMP_PROGRAM = "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P";
export const PUMP_FEES_PROGRAM = "pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ";
export const PUMP_AMM_PROGRAM = "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA";
export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const SYSTEM_PROGRAM = "11111111111111111111111111111111";

// ---------------------------------------------------------------- decoding
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export function unb58(s) {
  let n = 0n;
  for (const c of s) {
    const i = B58.indexOf(c);
    if (i < 0) throw new Error("invalid base58");
    n = n * 58n + BigInt(i);
  }
  const out = [];
  while (n > 0n) {
    out.unshift(Number(n & 255n));
    n >>= 8n;
  }
  for (const c of s) {
    if (c !== "1") break;
    out.unshift(0);
  }
  return Buffer.from(out);
}
export const isAddress = (s) => {
  try {
    return typeof s === "string" && unb58(s).length === 32;
  } catch {
    return false;
  }
};

// Program-derived addresses: sha256(seeds, bump, program, "ProgramDerivedAddress") that is NOT
// a valid ed25519 point. The point check is the curve25519 decompression test.
const P = 2n ** 255n - 19n;
const mod = (a) => ((a % P) + P) % P;
const pow = (b, e) => {
  let r = 1n;
  b = mod(b);
  while (e > 0n) {
    if (e & 1n) r = (r * b) % P;
    b = (b * b) % P;
    e >>= 1n;
  }
  return r;
};
const D = mod(-121665n * pow(121666n, P - 2n));
function onCurve(bytes) {
  const b = Buffer.from(bytes);
  b[31] &= 0x7f;
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(b[i]);
  const u = mod(y * y - 1n), v = mod(D * y * y + 1n);
  const x = mod(u * pow(v, 3n) * pow(u * pow(v, 7n), (P - 5n) / 8n));
  const vx2 = mod(v * x * x);
  return vx2 === u || vx2 === mod(-u);
}
export function findPda(seeds, program) {
  const pid = unb58(program);
  for (let bump = 255; bump >= 0; bump--) {
    const h = createHash("sha256");
    for (const s of seeds) h.update(s); // Buffers; plain strings are UTF-8 seeds
    h.update(Buffer.from([bump]));
    h.update(pid);
    h.update(Buffer.from("ProgramDerivedAddress"));
    const d = h.digest();
    if (!onCurve(d)) return b58(d);
  }
  throw new Error("no PDA");
}
export const bondingCurvePda = (mint) => findPda([Buffer.from("bonding-curve"), unb58(mint)], PUMP_PROGRAM);
export const sharingConfigPda = (mint) => findPda([Buffer.from("sharing-config"), unb58(mint)], PUMP_FEES_PROGRAM);
export const creatorVaultPda = (creator) => findPda([Buffer.from("creator-vault"), unb58(creator)], PUMP_PROGRAM);

export function b58(buf) {
  let n = 0n;
  for (const b of buf) n = n * 256n + BigInt(b);
  let s = "";
  while (n > 0n) {
    s = B58[Number(n % 58n)] + s;
    n /= 58n;
  }
  for (const b of buf) {
    if (b !== 0) break;
    s = "1" + s;
  }
  return s;
}

function decodeTrade(b) {
  if (b.length < 225) return null;
  const u64 = (o) => Number(b.readBigUInt64LE(o));
  let ix = "";
  if (b.length >= 262) {
    const n = b.readUInt32LE(258);
    if (n < 64 && b.length >= 262 + n) ix = b.subarray(262, 262 + n).toString();
  }
  return {
    mint: b58(b.subarray(8, 40)),
    quote: u64(40), // lamports for SOL pairs; quote units for custom pairs
    tokens: u64(48),
    isBuy: b[56] === 1,
    user: b58(b.subarray(57, 89)),
    ts: u64(89),
    feeBps: u64(161),
    fee: u64(169),
    creatorFeeBps: u64(209),
    creatorFee: u64(217),
    ix,
  };
}

function decodeCreate(b) {
  let o = 8;
  const str = () => {
    const n = b.readUInt32LE(o);
    if (n > 512) throw new Error("bad string");
    const v = b.subarray(o + 4, o + 4 + n).toString();
    o += 4 + n;
    return v;
  };
  const name = str(), symbol = str();
  str(); // uri
  if (b.length < o + 201) return null;
  return {
    name,
    symbol,
    mint: b58(b.subarray(o, o + 32)),
    curve: b58(b.subarray(o + 32, o + 64)),
    user: b58(b.subarray(o + 64, o + 96)),
    creator: b58(b.subarray(o + 96, o + 128)),
    ts: Number(b.readBigInt64LE(o + 128)),
    virtualQuote: b.readBigUInt64LE(o + 144),
    supply: Number(b.readBigUInt64LE(o + 160)),
    mayhem: b[o + 200] === 1,
  };
}

// Account layouts from the pump programs' on-chain IDLs (anchor:idl accounts, Dec 2026).
// Older accounts are shorter: fields past the end read as absent.
export function decodeBondingCurve(data) {
  const b = Buffer.from(data, "base64");
  if (b.length < 49) return null;
  const u64 = (o) => (b.length >= o + 8 ? Number(b.readBigUInt64LE(o)) : null);
  const flag = (o) => (b.length > o ? b[o] === 1 : null);
  const key = (o) => (b.length >= o + 32 ? b58(b.subarray(o, o + 32)) : null);
  return {
    virtualTokenReserves: u64(8),
    virtualQuoteReserves: u64(16),
    realTokenReserves: u64(24),
    realQuoteReserves: u64(32),
    supply: u64(40),
    complete: flag(48),
    creator: key(49),
    mayhem: flag(81),
    cashback: flag(82),
    quoteMint: key(83),
    creatorFeeBps: u64(115),
    canEditCreatorFee: flag(123),
    holderReward: flag(124),
  };
}

export function decodeSharingConfig(data) {
  const b = Buffer.from(data, "base64");
  if (b.length < 80) return null;
  const n = b.readUInt32LE(76);
  const shareholders = [];
  for (let i = 0; i < Math.min(n, 32) && 80 + i * 34 + 34 <= b.length; i++) {
    const o = 80 + i * 34;
    shareholders.push({ address: b58(b.subarray(o, o + 32)), bps: b.readUInt16LE(o + 32) });
  }
  return {
    version: b[9],
    status: b[10] === 1 ? "active" : "paused",
    mint: b58(b.subarray(11, 43)),
    admin: b58(b.subarray(43, 75)),
    adminRevoked: b[75] === 1,
    shareholders,
  };
}

export function decodeEvents(logs = []) {
  const creates = [], trades = [];
  for (const l of logs) {
    if (!l.startsWith("Program data: ")) continue;
    let b;
    try {
      b = Buffer.from(l.slice(14), "base64");
    } catch {
      continue;
    }
    const d = b.subarray(0, 8).toString("hex");
    try {
      if (d === TRADE_DISC) {
        const t = decodeTrade(b);
        if (t) trades.push(t);
      } else if (d === CREATE_DISC) {
        const c = decodeCreate(b);
        if (c) creates.push(c);
      }
    } catch {
      /* layout we don't understand: skip */
    }
  }
  return { creates, trades, truncated: logs.some((l) => l.startsWith("Log truncated")) };
}

// ---------------------------------------------------------------- analysis
const median = (a) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

const MAX_SIG_PAGES = 12;
const MAX_EARLY_TXS = 160;
const MAX_WALLET_CHECKS = 12;

// Is this wallet fresh (under 10 transactions before `beforeSig`, or in total), and who funded it?
export async function checkWallet(wallet, beforeSig) {
  const prior = await getSigs(wallet, beforeSig ? { limit: 10, before: beforeSig } : { limit: 10 });
  const fresh = prior.length < 10;
  let funder = null;
  if (fresh && prior.length) {
    const first = await getTx(prior[prior.length - 1].signature);
    const keys = first?.transaction?.message?.accountKeys;
    if (keys?.length) funder = keys[0]; // fee payer of the wallet's first-ever tx: usually whoever sent it SOL
  }
  return { priorTxs: prior.length, fresh, funder: funder === wallet ? null : funder };
}

// `sigs`: the mint's full signature list, if the caller already paged it (skips re-fetching).
export async function analyzeLaunch(createSig, { checkWallets = true, sigs: knownSigs = null, maxWalletChecks = MAX_WALLET_CHECKS } = {}) {
  const ctx = await getTx(createSig);
  if (!ctx || ctx.meta?.err) return null;
  const { creates } = decodeEvents(ctx.meta.logMessages);
  const c = creates[0];
  if (!c) return null;
  const slot = ctx.slot;

  // Collect every successful signature touching the mint in blocks 0..WINDOW.
  // Signatures come newest-first, so page back until the creation tx shows up.
  const early = [];
  let before, reachedStart = false;
  if (knownSigs) {
    for (const s of knownSigs) if (s.signature !== createSig && !s.err && s.slot >= slot && s.slot <= slot + WINDOW) early.push(s);
    reachedStart = true;
  }
  for (let page = 0; page < MAX_SIG_PAGES && !reachedStart; page++) {
    const sigs = await getSigs(c.mint, before ? { before } : {});
    for (const s of sigs) {
      if (s.signature === createSig) reachedStart = true;
      else if (!s.err && s.slot >= slot && s.slot <= slot + WINDOW) early.push(s);
    }
    if (sigs.length < 1000) reachedStart = true;
    else before = sigs[sigs.length - 1].signature;
  }
  if (!reachedStart) return { skipped: "too-active", mint: c.mint, sig: createSig, slot };

  const txs = await mapLimit(early.slice(0, MAX_EARLY_TXS), 4, (s) => getTx(s.signature).catch(() => null));
  const sources = [{ slot, sig: createSig, tx: ctx }, ...early.slice(0, MAX_EARLY_TXS).map((s, i) => ({ slot: s.slot, sig: s.signature, tx: txs[i] }))];

  const dev = new Set([c.user, c.creator]);
  const supply = c.supply || 1e15;
  const quoteIsSol = c.virtualQuote === DEFAULT_VIRTUAL_SOL;
  const blocks = Array.from({ length: WINDOW + 1 }, (_, n) => ({ n, buyers: 0, pct: 0, sol: 0, sellPct: 0, trades: 0 }));
  const feeObs = Array.from({ length: WINDOW + 1 }, () => []);
  const buyers = new Map(); // wallet -> { block, pct, sol, sig }
  let devPct = 0, devSol = 0, truncated = false;

  for (const src of sources) {
    if (!src.tx || src.tx.meta?.err) continue;
    const ev = decodeEvents(src.tx.meta.logMessages);
    truncated ||= ev.truncated;
    const off = src.slot - slot;
    for (const t of ev.trades) {
      if (t.mint !== c.mint || off < 0 || off > WINDOW) continue;
      const pct = (t.tokens / supply) * 100;
      const sol = quoteIsSol ? t.quote / 1e9 : 0;
      const isDev = dev.has(t.user);
      // pump.fun's own Mayhem agent: not a sniper, and it trades at a 0 bps protocol fee.
      if (t.user === MAYHEM_AGENT) continue;
      if (!isDev) feeObs[off].push(t.feeBps);
      if (!t.isBuy) {
        if (!isDev) blocks[off].sellPct += pct;
        continue;
      }
      if (isDev) {
        devPct += pct;
        devSol += sol;
        continue;
      }
      const b = blocks[off];
      b.trades++;
      b.pct += pct;
      b.sol += sol;
      const w = buyers.get(t.user);
      if (w) {
        w.pct += pct;
        w.sol += sol;
      } else buyers.set(t.user, { wallet: t.user, block: off, pct, sol, sig: src.sig });
    }
  }
  for (const w of buyers.values()) blocks[w.block].buyers++;

  // Wallet checks: fresh wallets and shared funders among the earliest buyers.
  const wallets = [...buyers.values()].sort((a, b) => a.block - b.block || b.pct - a.pct);
  if (checkWallets) {
    await mapLimit(wallets.slice(0, maxWalletChecks), 3, async (w) => {
      try {
        Object.assign(w, await checkWallet(w.wallet, w.sig));
      } catch {
        /* leave unchecked */
      }
    });
  }
  const funderCount = new Map();
  for (const w of wallets) if (w.funder) funderCount.set(w.funder, (funderCount.get(w.funder) || 0) + 1);
  let freshPct = 0, linkedPct = 0;
  for (const w of wallets) {
    w.devFunded = !!w.funder && dev.has(w.funder);
    w.sharedFunder = !!w.funder && funderCount.get(w.funder) >= 2;
    if (w.fresh) freshPct += w.pct;
    if (w.devFunded || w.sharedFunder) linkedPct += w.pct;
    delete w.sig;
  }

  const round = (x, d = 3) => Math.round(x * 10 ** d) / 10 ** d;
  return {
    mint: c.mint,
    name: c.name.slice(0, 40),
    symbol: c.symbol.slice(0, 16),
    sig: createSig,
    slot,
    time: ctx.blockTime,
    dev: c.user,
    creator: c.creator,
    mayhem: c.mayhem,
    quoteIsSol,
    devPct: round(devPct),
    devSol: round(devSol, 4),
    blocks: blocks.map((b) => ({ ...b, pct: round(b.pct), sol: round(b.sol, 4), sellPct: round(b.sellPct) })),
    // Protocol fee (bps) charged to non-creator trades in each block. Block0 fee shows up as block 0 > 95.
    feeBps: feeObs.map((a) => ({ n: a.length, median: median(a), max: a.length ? Math.max(...a) : null })),
    freshPct: round(freshPct),
    linkedPct: round(linkedPct),
    wallets: wallets.slice(0, 20).map((w) => ({ ...w, pct: round(w.pct), sol: round(w.sol, 4) })),
    earlyTxs: early.length,
    truncated,
    analyzedAt: Math.floor(Date.now() / 1000),
  };
}
