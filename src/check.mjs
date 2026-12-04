// Coin check: everything worth knowing about one pump.fun coin before buying it, from chain data.
//   launch sniping/bundling · holder concentration and shared funders · creator's other coins
//   · fee setup (creator fees vs cashback vs holder rewards, fee split, lock status)
import {
  rpc, getSigs, getMultipleAccounts, analyzeLaunch, checkWallet, mapLimit, isAddress, b58, RPC_URL,
  bondingCurvePda, sharingConfigPda, creatorVaultPda, decodeBondingCurve, decodeSharingConfig,
  PUMP_PROGRAM, PUMP_AMM_PROGRAM, PUMP_FEES_PROGRAM, SYSTEM_PROGRAM, TOKEN_PROGRAM, TOKEN_2022_PROGRAM, MAYHEM_AGENT,
} from "./lib.mjs";

const PUBLIC = RPC_URL.includes("api.mainnet-beta.solana.com");
const MAX_MINT_PAGES = PUBLIC ? 15 : 60; // 1,000 signatures a page
const HOLDER_CHECKS = PUBLIC ? 8 : 15;
const INITIAL_REAL_TOKENS = 793_100_000_000_000; // tokens sold on a standard curve before it graduates
const ZERO = "11111111111111111111111111111111";
const WSOL = "So11111111111111111111111111111111111111112";
const QUOTES = { [WSOL]: "SOL", EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: "USDC", Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: "USDT" };
const VAULT_RENT = 890_880; // rent-exempt minimum of an empty account

export class CheckError extends Error {}

const round = (x, d = 3) => (x == null ? null : Math.round(x * 10 ** d) / 10 ** d);
const chunks = (a, n) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

function mintMeta(acc) {
  const info = acc?.data?.parsed?.info;
  if (!info) return {};
  const md = info.extensions?.find((e) => e.extension === "tokenMetadata")?.state;
  return {
    name: md?.name?.slice(0, 60) || "",
    symbol: md?.symbol?.slice(0, 20) || "",
    decimals: info.decimals,
    supply: Number(info.supply),
    mintAuthority: info.mintAuthority || null,
    freezeAuthority: info.freezeAuthority || null,
    program: acc.owner,
  };
}

async function tokenAccountsOf(owner) {
  const out = [];
  for (const programId of [TOKEN_2022_PROGRAM, TOKEN_PROGRAM]) {
    const r = await rpc("getTokenAccountsByOwner", [owner, { programId }, { encoding: "jsonParsed", commitment: "confirmed" }]);
    for (const a of r.value) {
      const i = a.account.data.parsed?.info;
      if (i) out.push({ mint: i.mint, amount: Number(i.tokenAmount.amount) });
    }
  }
  return out;
}

export async function checkCoin(mint, { step = () => {}, cachedLaunch = null, sample = [] } = {}) {
  if (!isAddress(mint)) throw new CheckError("That isn't a valid Solana address.");

  // ------------------------------------------------------------ coin + fee accounts
  step("Reading the bonding curve and fee settings");
  const curveKey = bondingCurvePda(mint), shareKey = sharingConfigPda(mint);
  const [curveAcc, shareAcc, mintAcc] = await getMultipleAccounts([curveKey, shareKey, mint], "jsonParsed");
  if (!mintAcc) throw new CheckError("There's no token at that address.");
  if (!curveAcc || curveAcc.owner !== PUMP_PROGRAM) throw new CheckError("This token has no pump.fun bonding curve, so it isn't a pump.fun coin.");
  const curve = decodeBondingCurve(curveAcc.data[0]);
  const sharing = shareAcc?.owner === PUMP_FEES_PROGRAM ? decodeSharingConfig(shareAcc.data[0]) : null;
  const meta = mintMeta(mintAcc);
  // Nominal supply (1B): the base for launch buys, creator holdings and market cap, as on pump.fun.
  // Holder shares use the tokens that exist, which for Mayhem Mode coins adds the agent's ~1B.
  const supply = curve.supply || meta.supply || 1e15;
  const mintSupply = meta.supply || supply;
  const decimals = meta.decimals ?? 6;
  const quoteMint = !curve.quoteMint || curve.quoteMint === ZERO ? WSOL : curve.quoteMint;

  // Coins from before the creator field existed store the zero address there.
  const curveCreator = curve.creator && curve.creator !== ZERO ? curve.creator : null;
  const second = [curveCreator ? creatorVaultPda(curveCreator) : mint, ...(quoteMint === WSOL ? [] : [quoteMint])];
  const [vaultRaw, quoteAcc] = await getMultipleAccounts(second, "jsonParsed");
  const vaultAcc = curveCreator ? vaultRaw : null;
  const quoteDecimals = quoteMint === WSOL ? 9 : quoteAcc?.data?.parsed?.info?.decimals ?? 6;
  const quoteSymbol = QUOTES[quoteMint] || `${quoteMint.slice(0, 4)}…`;
  const ui = (raw) => raw / 10 ** decimals;
  const quoteUi = (raw) => raw / 10 ** quoteDecimals;
  const live = !curve.complete && curve.virtualTokenReserves > 0;
  const price = live ? quoteUi(curve.virtualQuoteReserves) / ui(curve.virtualTokenReserves) : null;
  const coin = {
    supply: ui(supply),
    mintSupply: ui(mintSupply),
    quoteSymbol,
    quoteMint,
    graduated: !!curve.complete,
    progress: curve.complete ? 100 : round(Math.max(0, Math.min(100, ((INITIAL_REAL_TOKENS - curve.realTokenReserves) / INITIAL_REAL_TOKENS) * 100)), 1),
    marketCap: price != null ? round(price * ui(supply), 2) : null,
    curveLiquidity: round(quoteUi(curve.realQuoteReserves), 3),
    mayhem: !!curve.mayhem,
    mintAuthority: meta.mintAuthority,
    freezeAuthority: meta.freezeAuthority,
    tokenProgram: meta.program === TOKEN_2022_PROGRAM ? "Token-2022" : "SPL Token",
  };
  const fees = {
    mode: curve.cashback ? "cashback" : curve.holderReward ? "holders" : "creator",
    creatorFeeBps: curve.creatorFeeBps || null, // null: platform default (0.30%)
    canEditCreatorFee: !!curve.canEditCreatorFee,
    recipient: curveCreator,
    recipientIsSplit: !!sharing && curveCreator === shareKey,
    split: sharing && {
      status: sharing.status,
      admin: sharing.admin,
      locked: sharing.adminRevoked,
      shareholders: sharing.shareholders.map((s) => ({ address: s.address, pct: s.bps / 100 })),
    },
    unclaimed: quoteMint === WSOL && vaultAcc ? round(Math.max(0, vaultAcc.lamports - VAULT_RENT) / 1e9, 4) : null,
  };

  // ------------------------------------------------------------ launch
  let launch = cachedLaunch && cachedLaunch.mint === mint ? cachedLaunch : null, launchNote = null, totalTxs = null;
  if (!launch) {
    step("Paging back to the launch transaction");
    const sigs = [];
    let before, complete = false;
    for (let p = 0; p < MAX_MINT_PAGES; p++) {
      const page = await getSigs(mint, before ? { before } : {});
      sigs.push(...page);
      if (page.length < 1000) {
        complete = true;
        break;
      }
      before = page[page.length - 1].signature;
      step(`Paging back to the launch transaction (${sigs.length.toLocaleString()} transactions so far)`);
    }
    if (complete) {
      totalTxs = sigs.length;
      step("Reading who bought in the first blocks");
      for (const s of sigs.filter((x) => !x.err).slice(-3).reverse()) {
        const r = await analyzeLaunch(s.signature, { sigs, maxWalletChecks: 8 });
        if (r && !r.skipped && r.mint === mint) {
          launch = r;
          break;
        }
      }
      if (!launch) launchNote = "Couldn't find this coin's creation event.";
    } else {
      launchNote = `This coin has more than ${sigs.length.toLocaleString()} transactions. Paging back to its launch needs a faster RPC (set RPC_URL).`;
    }
  }
  const devSet = new Set([launch?.dev, launch?.creator, curveCreator].filter(Boolean));

  // Early buyers who also bought other launches in their creation block, from the dashboard's sample.
  let repeat = null;
  if (launch && sample.length) {
    const here = new Set(launch.wallets.map((w) => w.wallet));
    const seen = new Map(); // wallet -> other mints
    const others = new Map(); // mint -> { mint, symbol, time }
    for (const l of sample) {
      if (l.mint === mint) continue;
      for (const w of l.wallets || []) {
        if (w.block !== 0 || !here.has(w.wallet)) continue;
        if (!seen.has(w.wallet)) seen.set(w.wallet, new Set());
        seen.get(w.wallet).add(l.mint);
        others.set(l.mint, { mint: l.mint, symbol: l.symbol, time: l.time });
      }
    }
    launch = { ...launch, wallets: launch.wallets.map((w) => ({ ...w, otherLaunches: seen.get(w.wallet)?.size || 0 })) };
    if (seen.size)
      repeat = { wallets: seen.size, launches: others.size, sampleSize: sample.length - 1, examples: [...others.values()].sort((a, b) => b.time - a.time).slice(0, 8) };
  }

  // ------------------------------------------------------------ holders
  step("Reading the largest holders");
  let holders = null, holdersNote = null;
  try {
    // Every token account of this mint, as (owner, amount) only. Much cheaper on the public RPC
    // than getTokenLargestAccounts, and it gives the full holder count.
    const tokenProgram = meta.program === TOKEN_PROGRAM ? TOKEN_PROGRAM : TOKEN_2022_PROGRAM;
    const filters = [{ memcmp: { offset: 0, bytes: mint } }];
    if (tokenProgram === TOKEN_PROGRAM) filters.push({ dataSize: 165 });
    const accts = await rpc("getProgramAccounts", [tokenProgram, { encoding: "base64", dataSlice: { offset: 32, length: 40 }, filters }]);
    const byOwner = new Map();
    for (const a of accts) {
      const b = Buffer.from(a.account.data[0], "base64");
      const amount = Number(b.readBigUInt64LE(32));
      if (!amount) continue;
      const owner = b58(b.subarray(0, 32));
      byOwner.set(owner, (byOwner.get(owner) || 0) + amount);
    }
    const top = [...byOwner.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20);
    const ownerAccs = top.length ? await getMultipleAccounts(top.map(([o]) => o), "base64") : [];
    const list = top.map(([owner, amount], i) => {
      const p = ownerAccs[i]?.owner || null;
      const kind = owner === curveKey ? "curve" : owner === MAYHEM_AGENT ? "mayhem" : p === PUMP_AMM_PROGRAM ? "pool" : p && p !== SYSTEM_PROGRAM ? "program" : "wallet";
      return { owner, kind, pct: (amount / mintSupply) * 100 };
    });
    const holderCount = byOwner.size;
    const early = new Map((launch?.wallets || []).map((w) => [w.wallet, w]));
    for (const h of list) {
      h.isCreator = devSet.has(h.owner);
      const e = early.get(h.owner);
      if (e) Object.assign(h, { earlyBlock: e.block, fresh: e.fresh, funder: e.funder, priorTxs: e.priorTxs });
    }
    const wallets = list.filter((h) => h.kind === "wallet");
    step("Checking where the top holders got their SOL");
    await mapLimit(wallets.filter((h) => h.funder === undefined && !h.isCreator).slice(0, HOLDER_CHECKS), 3, async (h) => {
      try {
        Object.assign(h, await checkWallet(h.owner));
      } catch {
        /* unchecked */
      }
    });
    // Shared funders across current holders and early buyers.
    const people = new Map();
    for (const w of launch?.wallets || []) people.set(w.wallet, { wallet: w.wallet, funder: w.funder, pctNow: 0, earlyBlock: w.block });
    for (const h of wallets) people.set(h.owner, { ...(people.get(h.owner) || {}), wallet: h.owner, funder: h.funder, pctNow: h.pct, earlyBlock: h.earlyBlock });
    const groups = new Map();
    for (const p of people.values()) if (p.funder) groups.set(p.funder, [...(groups.get(p.funder) || []), p]);
    const clusters = [...groups.entries()]
      .filter(([, ms]) => ms.length >= 2)
      .map(([funder, ms]) => ({ funder, byCreator: devSet.has(funder), wallets: ms.map((m) => ({ ...m, pctNow: round(m.pctNow) })), pctNow: round(ms.reduce((s, m) => s + (m.pctNow || 0), 0)) }))
      .sort((a, b) => b.pctNow - a.pctNow);
    for (const h of list) {
      h.pct = round(h.pct);
      h.inCluster = clusters.some((c) => c.wallets.some((w) => w.wallet === h.owner));
      h.fundedByCreator = !!h.funder && devSet.has(h.funder);
    }
    holders = {
      count: holderCount,
      list,
      top10Pct: round(wallets.slice(0, 10).reduce((s, h) => s + h.pct, 0), 2),
      curvePct: round(list.filter((h) => h.kind === "curve").reduce((s, h) => s + h.pct, 0), 2),
      poolPct: round(list.filter((h) => h.kind === "pool").reduce((s, h) => s + h.pct, 0), 2),
      agentPct: round(list.filter((h) => h.kind === "mayhem").reduce((s, h) => s + h.pct, 0), 2),
      clusters,
    };
  } catch (e) {
    holdersNote = `Couldn't read holders (${e.message}).`;
  }

  // ------------------------------------------------------------ creator's other coins
  step("Looking up the creator's other coins");
  const dev = launch?.dev || (fees.recipientIsSplit ? null : curveCreator);
  let creator = { wallet: dev, designated: launch?.creator || null, coins: [], holdsNowPct: null, note: null };
  if (dev) {
    try {
      const accs = await tokenAccountsOf(dev);
      const here = accs.filter((a) => a.mint === mint).reduce((s, a) => s + a.amount, 0);
      creator.holdsNowPct = round((here / supply) * 100, 2);
      const held = new Map();
      for (const a of accs) if (a.mint !== mint) held.set(a.mint, (held.get(a.mint) || 0) + a.amount);
      const candidates = [...held.keys()].slice(0, 400);
      const mine = [];
      for (const part of chunks(candidates, 100)) {
        const cs = await getMultipleAccounts(part.map(bondingCurvePda), "base64");
        cs.forEach((c, i) => {
          if (c?.owner !== PUMP_PROGRAM) return;
          const d = decodeBondingCurve(c.data[0]);
          if (d?.creator === dev) mine.push({ mint: part[i], curve: d });
        });
      }
      const metas = [];
      for (const part of chunks(mine.slice(0, 100), 100)) metas.push(...(await getMultipleAccounts(part.map((m) => m.mint), "jsonParsed")));
      creator.coins = mine.map((m, i) => {
        const md = mintMeta(metas[i]);
        const liq = m.curve.realQuoteReserves / 1e9;
        return {
          mint: m.mint,
          name: md.name || "",
          symbol: md.symbol || "",
          status: m.curve.complete ? "graduated" : liq < 0.5 ? "near-empty" : "trading",
          creatorHoldsPct: round((held.get(m.mint) / (m.curve.supply || 1e15)) * 100, 2),
        };
      });
      creator.note = "Found from the creator's token accounts, so coins whose accounts they closed are missed.";
    } catch (e) {
      creator.note = `Couldn't read the creator's other coins (${e.message}).`;
    }
  } else creator.note = "The launch wallet is unknown, so other coins can't be looked up.";

  // ------------------------------------------------------------ signals
  const signals = [];
  const add = (id, level, title, detail) => signals.push({ id, level, title, detail });
  if (coin.mintAuthority || coin.freezeAuthority) add("authority", "warning", "Mint or freeze authority is still set", "Standard pump.fun coins have neither. Someone can mint more or freeze accounts.");
  if (launch) {
    const b0 = launch.blocks[0], earlyPct = launch.blocks.reduce((s, b) => s + b.pct, 0);
    if (!b0.buyers) add("block0", "ok", "No outside buyers in the creation block", earlyPct ? `Outsiders bought ${earlyPct.toFixed(1)}% in blocks 1–2.` : "No outside buying in the first three blocks either.");
    else add("block0", b0.pct >= 10 ? "warning" : b0.pct >= 3 ? "caution" : "ok", `${b0.buyers} outside wallet${b0.buyers > 1 ? "s" : ""} bought ${b0.pct.toFixed(1)}% in the creation block`, `${earlyPct.toFixed(1)}% went to outside buyers across blocks 0–2.`);
    const linked = launch.wallets.filter((w) => w.devFunded || w.sharedFunder);
    if (launch.wallets.some((w) => w.devFunded)) add("early-funding", "warning", "The creator funded an early buyer", "A wallet that bought in the first blocks got its first SOL from the creator.");
    else if (linked.length) add("early-funding", "warning", `${linked.length} early buyers share a funder`, "They got their first SOL from the same wallet, a common sign of a bundle.");
    else if (launch.wallets.some((w) => w.fresh && w.block === 0)) add("early-funding", "caution", "Fresh wallets bought in the creation block", "Wallets with almost no history bought at launch.");
    if (repeat)
      add("repeat-snipers", repeat.launches >= 3 ? "warning" : "caution", `${repeat.wallets} early buyer${repeat.wallets > 1 ? "s" : ""} also bought ${repeat.launches} other launch${repeat.launches > 1 ? "es" : ""} in block 0`,
        `Found in the ${repeat.sampleSize.toLocaleString()} launches the dashboard has sampled. Wallets that keep buying in the creation block are sniper bots or a launcher buying its own coins.`);
  } else add("launch", "unknown", "Launch not analysed", launchNote);
  // The creator's launch buy and what they hold now, as one signal: a big buy that was sold is not "OK".
  const devPct = launch ? launch.devPct : null;
  const nowPct = creator.holdsNowPct;
  const pct = (v) => `${v >= 1 ? v.toFixed(1) : v.toFixed(2)}%`;
  if (devPct != null && devPct >= 5) {
    const level = devPct >= 20 ? "warning" : "caution";
    if (nowPct != null && nowPct < devPct / 4)
      add("creator-stake", level, `Creator bought ${pct(devPct)} at launch and sold ${nowPct < 0.01 ? "all" : "most"} of it`, `They hold ${pct(nowPct)} now. Selling a big launch buy into later buyers pushes the price down.`);
    else add("creator-stake", level, `Creator bought ${pct(devPct)} at launch`, nowPct != null ? `They hold ${pct(nowPct)} now.` : null);
  } else if (nowPct != null) add("creator-stake", nowPct >= 10 ? "caution" : "ok", `Creator holds ${pct(nowPct)} now`, devPct != null ? `They bought ${pct(devPct)} at launch.` : null);
  if (holders) {
    const t = holders.top10Pct;
    if (holders.list.some((x) => x.kind === "wallet"))
      add("top10", t >= 50 ? "warning" : t >= 25 ? "caution" : "ok", `Top 10 holders own ${t.toFixed(1)}%`, "Wallets only: the bonding curve and PumpSwap pool are left out, but exchange wallets count.");
    else add("top10", "caution", "No wallet holds any of it", `Every token is back in the bonding curve or pool${holders.agentPct ? ", apart from the Mayhem Mode agent's allocation" : ""}.`);
    const big = holders.clusters.filter((c) => c.wallets.filter((w) => w.pctNow > 0).length >= 2);
    if (big.length) add("cluster", "warning", `${big[0].wallets.length} wallets share one funder and hold ${big[0].pctNow.toFixed(1)}%`, big[0].byCreator ? "The shared funder is the creator." : "One wallet sent each of them their first SOL.");
  } else add("holders", "unknown", "Holders not read", holdersNote);
  if (creator.coins.length) {
    const g = creator.coins.filter((c) => c.status === "graduated").length;
    const serial = creator.coins.length >= 5 && g / creator.coins.length < 0.1;
    add("creator-history", serial ? "caution" : "ok", `Creator has ${creator.coins.length} other coin${creator.coins.length > 1 ? "s" : ""}${g ? `, ${g} graduated` : ", none graduated"}`,
      serial ? `A serial launcher: fewer than 1 in 10 of their coins graduated. ${creator.note}` : creator.note);
  }
  if (fees.split && !fees.split.locked) add("fee-split", "caution", "Fee split can still be changed", `The admin can redirect creator fees.`);
  if (coin.graduated) add("curve", "ok", "Graduated to PumpSwap", null);
  else if (coin.curveLiquidity != null && coin.curveLiquidity < 0.5 && coin.quoteSymbol === "SOL")
    add("curve", "caution", `Only ${coin.curveLiquidity.toFixed(2)} SOL left in the bonding curve`, "Most buyers have already sold.");

  return {
    mint,
    name: meta.name || launch?.name || "",
    symbol: meta.symbol || launch?.symbol || "",
    checkedAt: Math.floor(Date.now() / 1000),
    rpc: PUBLIC ? "public" : "custom",
    coin: { ...coin, totalTxs },
    fees,
    launch,
    launchNote,
    repeat,
    holders,
    holdersNote,
    creator,
    signals,
  };
}
