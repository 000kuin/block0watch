// The Block0 verdict: does pump.fun's Block0 fee do what pump.fun said it would? Worked out from the
// collector's sampled launches against the published rules in criteria.json, which judge the fee on
// the goals in pump.fun's own announcement. Each Block0 rate is its own round, and rates that don't
// last 3 days are pooled into one. The home page and the
// server's /api/verdict both use this file, so they always agree.

const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const share = (arr, f) => (arr.length ? (arr.filter(f).length / arr.length) * 100 : null);
const mean = (arr, f) => (arr.length ? arr.reduce((s, l) => s + f(l), 0) / arr.length : null);
const sum = (arr, f) => arr.reduce((s, l) => s + f(l), 0);
const rd = (v, d) => (v == null ? null : Math.round(v * 10 ** d) / 10 ** d);
const pctTxt = (v, d = 1) => (v == null ? "—" : `${v.toFixed(d)}%`);
const bpsTxt = (b) => (b == null ? "an unknown rate" : `${(b / 100).toFixed(2)}%`);
export const fmtWhen = (t) => {
  const d = new Date(t * 1000);
  return `${d.toLocaleString("en-US", { month: "short", timeZone: "UTC" })} ${d.getUTCDate()}, ${d.toISOString().slice(11, 16)} UTC`;
};
export const fmtDay = (t) => { const d = new Date(t * 1000); return `${d.toLocaleString("en-US", { month: "short", timeZone: "UTC" })} ${d.getUTCDate()}`; };

// Median protocol fee (bps) on a launch's non-dev trades in block 0, and in blocks 1–2.
export const b0Fee = (l) => (l.feeBps[0].n ? l.feeBps[0].median : null);
export const laterFee = (l) => { const v = [l.feeBps[1], l.feeBps[2]].filter((f) => f.n).map((f) => f.median); return v.length ? median(v) : null; };

// When block-0 non-dev trades first paid more than the normal protocol fee, and more than the same
// coin's later trades (so a pair or mode with its own rate doesn't count), in two launches less
// than an hour apart. Returns that first launch, or null.
export function detectActivation(launches, normalBps = 95) {
  const hits = launches.filter((l) => {
    const m = l.feeBps[0].max ?? 0, later = laterFee(l);
    return m > normalBps + 0.5 && (later == null || m > later + 0.5);
  }).sort((a, b) => a.time - b.time);
  for (let i = 0; i + 1 < hits.length; i++) if (hits[i + 1].time - hits[i].time < 3600) return hits[i];
  return null;
}

// The rounds: one per Block0 rate, from switch-on. Every launch with block-0 non-dev trades is a
// sample of the rate (its block-0 fee over the normal one). A new round starts when `confirmLaunches`
// samples in a row, less than `confirmHours` apart, differ from the current rate by more than
// `changeBps`; a lone odd sample is left out. Returns [{ n, start, sig, next, rateBps, samples }].
export function detectRounds(launches, normalBps = 95, cfg = {}) {
  const act = detectActivation(launches, normalBps);
  if (!act) return [];
  const tol = cfg.changeBps ?? 2, k = cfg.confirmLaunches ?? 3, spanS = (cfg.confirmHours ?? 2) * 3600;
  const pts = launches.filter((l) => l.time >= act.time && b0Fee(l) != null).sort((a, b) => a.time - b.time)
    .map((l) => ({ t: l.time, sig: l.sig, r: b0Fee(l) - normalBps }));
  const rounds = [{ start: act.time, sig: act.sig, rates: [] }];
  let ref = null; // the current round's rate: the median of its first few samples
  for (let i = 0; i < pts.length; i++) {
    const cur = rounds[rounds.length - 1], p = pts[i];
    if (ref == null || Math.abs(p.r - ref) <= tol) {
      cur.rates.push(p.r);
      if (cur.rates.length <= 5) ref = median(cur.rates);
      continue;
    }
    const run = pts.slice(i, i + k);
    if (run.length === k && run.every((q) => Math.abs(q.r - p.r) <= tol) && run[k - 1].t - p.t < spanS) {
      rounds.push({ start: p.t, sig: p.sig, rates: [p.r] });
      ref = p.r;
    }
  }
  return rounds.map((r, i) => ({ n: i + 1, start: r.start, sig: r.sig, next: rounds[i + 1]?.start ?? null, rateBps: median(r.rates), samples: r.rates.length }));
}

// The measures, in %. "Non-dev" is every wallet except the creation signer and the designated
// creator (the dev wallet, exempt from the fee) and the Mayhem Mode agent. Supply measures are a
// share of the coin's supply, averaged over all launches, so they fall when fewer launches are
// sniped and when snipers take less.
const early = (l) => l.blocks.reduce((s, b) => s + b.pct, 0);
export const MEASURES = {
  supply0: { label: "Supply bought by non-dev wallets in block 0, average per launch", digits: 2, f: (a) => mean(a, (l) => l.blocks[0].pct) },
  // Of everything bought at launch (the dev wallet's buy plus non-dev buys in blocks 0–2), the
  // share bought outside the dev wallet. Blocks 1–2 count so that moving a bundle one block later
  // doesn't look like transparency.
  hidden02: { label: "Share of launch buying (blocks 0–2) done outside the dev wallet", digits: 1,
    f: (a) => { const o = sum(a, early), d = sum(a, (l) => l.devPct || 0); return o + d > 0 ? (100 * o) / (o + d) : null; } },
  supply02: { label: "Supply bought by non-dev wallets in blocks 0–2, average per launch", digits: 2, f: (a) => mean(a, early) },
  supply12: { label: "The same in blocks 1–2 only", digits: 2, f: (a) => mean(a, (l) => l.blocks[1].pct + l.blocks[2].pct) },
  sniped0: { label: "Launches with any non-dev buyer in block 0", digits: 1, f: (a) => share(a, (l) => l.blocks[0].buyers > 0) },
  devBig: { label: (c) => `Launches where the dev wallet buys ${c}% or more at launch`, digits: 1, f: (a, c) => share(a, (l) => l.devPct >= c) },
};

/*
  Returns {
    state: "no-data" | "not-yet" | "too-early" | "switched-off" | "yes" | "partly" | "moved" | "no",
    level: "unknown" | "warning" | "good" | "critical",   // for the status icon and label
    title, text, day,                                     // the verdict in words; day N since the fee was scheduled
    round,                                                // the round or pool the headline is about (null before switch-on)
    rounds: [{ n, nTo, pooled, rateBps, rates, start, sig, end, windowEnd, days, status, final, launches, state, level, title, supply0 }],
    rateHistory: [{ n, rateBps, start, sig, off, samples }], // every Block0 rate seen, in order (round n = rate n)
    scheduledAt, activatedAt, activationSig, windowEnd, daysIn, complete, windowDays,
    baseline: { n, from, to }, current: { n, from, to, label, word },
    fee: { median3h, n3h, normal, block0Bps },
    rules: [{ id, goal, question, title, text, status, answer, metrics: [{ label, base, now, target, kind, digits }] }],
    summary, short, criteria: { version, published },
  }
  Each entry in rounds is one rate (pooled: false, nTo = n) or a pool of short-lived rates n..nTo
  (pooled: true, rateBps null, rates listed), scored on the 7 days from the first one's start.
  Round status: "running" (under 7 days, rate unchanged), "done" (7 days at the rate), "cut-short"
  (the rate changed after at least minDays: scored on what it had), "too-short" (changed sooner:
  not scored), "off" (a 0% rate: the fee switched off, not scored). A pool's status is the same,
  where "the rate changed" means a rate settled for minDays or the fee was switched off.
  Rule status: "met" | "not-met" (final), "on-track" | "off-track" (round running), "waiting"
  (no fee yet, or off), "not-yet" | "off" (the fee-on rule).
  Metric kind: "max" (scored: now must be at most target) or "context" (shown, not scored).
*/
export function computeVerdict(launches, criteria, nowSec = Date.now() / 1000) {
  const R = Object.fromEntries(criteria.rules.map((r) => [r.id, r]));
  const normal = criteria.normalFeeBps;
  const scheduled = Date.parse(criteria.feeScheduled) / 1000;
  const W = criteria.windowDays, windowS = W * 86400, minDays = criteria.rounds?.minDays ?? 3;
  const newest = launches.length ? Math.max(...launches.map((l) => l.time)) : null;
  const day = Math.max(1, Math.floor((nowSec - scheduled) / 86400) + 1);
  const span = (set) => (set.length ? { n: set.length, from: Math.min(...set.map((l) => l.time)), to: Math.max(...set.map((l) => l.time)) } : { n: 0, from: null, to: null });
  const recentB0 = newest == null ? [] : launches.filter((l) => l.time >= newest - 3 * 3600).map(b0Fee).filter((v) => v != null);

  // The baseline and the targets, the same for every round.
  const base = launches.filter((l) => l.time < scheduled);
  const rLess = R["less-sniped"], rTr = R.transparent, rFair = R.fairer;
  const B = {
    s0: MEASURES.supply0.f(base), h: MEASURES.hidden02.f(base), s02: MEASURES.supply02.f(base),
    s12: MEASURES.supply12.f(base), sn: MEASURES.sniped0.f(base), dv: MEASURES.devBig.f(base, rTr.devBigPct),
  };
  const T = {
    s0: B.s0 == null ? null : B.s0 * rLess.maxRatio, h: B.h == null ? null : B.h * rTr.maxRatio,
    s02: B.s02 == null ? null : B.s02 * rFair.maxRatio,
  };
  const against = (v, d) => (v == null ? `; there's no baseline from before ${fmtDay(scheduled)} yet` : `, against ${pctTxt(v, d)} before`);
  const target = (t, d) => (t == null ? "" : ` Target: ${pctTxt(t, d)} or less.`);
  const metric = (key, b, n, t, kind = "max", arg) => {
    const M = MEASURES[key], d = M.digits;
    return { label: typeof M.label === "function" ? M.label(arg) : M.label, base: rd(b, d), now: rd(n, d), target: kind === "max" ? rd(t, d) : null, kind, digits: d };
  };
  const pick = (r) => ({ id: r.id, goal: r.goal ?? null, question: r.question, title: r.title, text: r.text });

  // Score a set of launches on the three goals. mode: "waiting" (no fee, or off), "window" (a
  // round under way), "done" (a round being scored). label: the period, for the answers.
  function score(set, mode, label) {
    const N = {
      s0: MEASURES.supply0.f(set), h: MEASURES.hidden02.f(set), s02: MEASURES.supply02.f(set),
      s12: MEASURES.supply12.f(set), sn: MEASURES.sniped0.f(set), dv: MEASURES.devBig.f(set, rTr.devBigPct),
    };
    const ok = (k) => N[k] != null && T[k] != null && N[k] <= T[k];
    const pass1 = ok("s0"), pass2 = ok("h"), pass3 = ok("s02");
    const status = (pass) => (mode === "waiting" ? "waiting" : mode === "window" ? (pass ? "on-track" : "off-track") : pass ? "met" : "not-met");
    const rules = [
      { ...pick(rLess), status: status(pass1),
        answer: `Non-dev wallets bought ${pctTxt(N.s0, 2)} of a coin's supply in block 0 on average ${label}${against(B.s0, 2)}.${target(T.s0, 2)}`,
        metrics: [metric("supply0", B.s0, N.s0, T.s0), metric("sniped0", B.sn, N.sn, null, "context")] },
      { ...pick(rTr), status: status(pass2),
        answer: `${pctTxt(N.h)} of launch buying (blocks 0–2) was done outside the dev wallet ${label}${against(B.h, 1)}.${target(T.h, 1)}`,
        metrics: [metric("hidden02", B.h, N.h, T.h), metric("devBig", B.dv, N.dv, null, "context", rTr.devBigPct)] },
      { ...pick(rFair), status: status(pass3),
        answer: `Non-dev wallets bought ${pctTxt(N.s02, 2)} of a coin's supply in blocks 0–2 on average ${label}${against(B.s02, 2)}.${target(T.s02, 2)}`
          + (mode !== "waiting" && pass1 && !pass3 ? ` Blocks 1–2 alone went from ${pctTxt(B.s12, 2)} to ${pctTxt(N.s12, 2)}.` : ""),
        metrics: [metric("supply02", B.s02, N.s02, T.s02), metric("supply12", B.s12, N.s12, null, "context")] },
    ];
    const [state, level, title] = !pass1 ? ["no", "critical", "No"] : !pass3 ? ["moved", "warning", "Moved, not fixed"]
      : !pass2 ? ["partly", "warning", "Partly"] : ["yes", "good", "Yes, it's working"];
    return { N, rules, state, level, title };
  }

  // The rate history (one entry per Block0 rate), grouped into the periods that get a verdict. A
  // rate that lasts less than minDays is pooled with the rates after it until the pool covers W
  // days, so changing the rate often can't avoid a verdict. A rate that settles (lasts minDays)
  // before the pool's W days are up ends the pool where it began and gets its own round; one that
  // settles later is in the pool and also gets its own round. Switching the fee off ends a pool too.
  const raw = detectRounds(launches, normal, criteria.rounds);
  const minS = minDays * 86400;
  const endOf = (r) => r.next ?? newest;
  const isOff = (r) => r.rateBps != null && r.rateBps <= 0.5;
  const isShort = (r) => endOf(r) - r.start < minS;
  const groups = [];
  for (let i = 0; i < raw.length; ) {
    const r = raw[i];
    if (isOff(r) || !isShort(r)) { groups.push([r]); i++; continue; }
    const g = [r], wEnd = r.start + windowS;
    let j = i + 1, own = null;
    while (j < raw.length && raw[j].start < wEnd && !isOff(raw[j])) {
      if (isShort(raw[j])) { g.push(raw[j++]); continue; }
      if (raw[j].start + minS > wEnd) { g.push(raw[j]); own = raw[j]; j++; }
      break;
    }
    groups.push(g);
    if (own) groups.push([own]);
    i = j;
  }

  // Score a period on its launches. cap: how the final verdict text opens.
  const finish = (p) => {
    const final = p.status === "done" || p.status === "cut-short";
    const s = score(p.set, final ? "done" : p.status === "running" ? "window" : "waiting", p.label);
    const title = final ? s.title : { running: "Too early to call", "too-short": "Too short to score", off: "Fee off" }[p.status];
    return { ...p, end: Number.isFinite(p.end) ? p.end : null, final, s, title, state: final ? s.state : null, level: final ? s.level : "unknown" };
  };
  // One rate, scored on its own first W days.
  function single(r) {
    const rate = bpsTxt(r.rateBps), off = isOff(r);
    const windowEnd = r.start + windowS;
    const cut = !off && r.next != null && r.next < windowEnd ? r.next : null;
    const end = off ? (r.next ?? Infinity) : cut ?? windowEnd;
    const set = launches.filter((l) => l.time >= r.start && l.time < end);
    const days = Math.max(0, off ? endOf(r) - r.start : cut != null ? cut - r.start : Math.min(windowS, newest - r.start)) / 86400;
    const status = off ? "off" : cut != null ? (days >= minDays ? "cut-short" : "too-short") : newest >= windowEnd ? "done" : "running";
    const first = r.n === 1, d = days.toFixed(1);
    const label = { off: "since it was switched off",
      running: first ? "since it switched on" : `since it changed to ${rate}`,
      done: first ? `in the ${W} days after it switched on` : `in the ${W} days after it changed to ${rate}`,
      "cut-short": `in the ${d} days at ${rate}`, "too-short": `in the ${d} days at ${rate}` }[status];
    const word = { off: "Since switch-off", running: first ? "Since switch-on" : `Since ${rate}` }[status] ?? "In the window";
    const short = { off: "since the fee was switched off", running: first ? "since the fee switched on" : `since the fee changed to ${rate}`,
      done: first ? `in the ${W} days after the fee` : `in the ${W} days at ${rate}` }[status] ?? `in ${d} days at ${rate}`;
    const cap = { done: first ? `In the ${W} days after the ${rate} Block0 fee switched on` : `In the ${W} days after the Block0 fee changed to ${rate}`,
      "cut-short": `In the ${d} days the ${rate} rate lasted` }[status] ?? null;
    return finish({ n: r.n, nTo: r.n, pooled: false, rateBps: r.rateBps, rates: [r.rateBps], start: r.start, sig: r.sig,
      rate, off, windowEnd, end, set, days, status, label, word, short, cap });
  }
  // Short-lived rates, pooled: scored together on the W days from the first one's start.
  function pool(g) {
    const a = g[0], z = g.at(-1), t0 = a.start, wEnd = t0 + windowS, lastEnd = endOf(z);
    const days = Math.max(0, Math.min(wEnd, lastEnd) - t0) / 86400, d = days.toFixed(1);
    const status = lastEnd >= wEnd ? "done" : z.next == null ? "running" : days >= minDays ? "cut-short" : "too-short";
    const end = status === "running" ? wEnd : Math.min(wEnd, lastEnd);
    const set = launches.filter((l) => l.time >= t0 && l.time < end);
    const rates = g.map((r) => r.rateBps), lo = bpsTxt(Math.min(...rates)), hi = bpsTxt(Math.max(...rates)), range = `${lo} to ${hi}`;
    const label = { running: `since ${fmtDay(t0)}, at rates from ${range}`, done: `in the ${W} days from ${fmtDay(t0)}, at rates from ${range}` }[status]
      ?? `in the ${d} days from ${fmtDay(t0)}, at rates from ${range}`;
    const word = status === "running" ? `Since ${fmtDay(t0)}` : "In the window";
    const short = { running: `since ${fmtDay(t0)}, as the rate kept changing`, done: `in ${W} days of changing rates` }[status] ?? `in ${d} days of changing rates`;
    const cap = { done: `In the ${W} days from ${fmtWhen(t0)}, while the Block0 rate kept changing (${range})`,
      "cut-short": `In the ${d} days of changing rates from ${fmtWhen(t0)} (${range})` }[status] ?? null;
    return finish({ n: a.n, nTo: z.n, pooled: true, rateBps: null, rates, start: t0, sig: a.sig,
      rate: `${lo}–${hi}`, off: false, windowEnd: wEnd, end, set, days, status, label, word, short, cap });
  }
  const rounds = groups.map((g) => (g.length === 1 ? single(g[0]) : pool(g)));
  const latest = rounds.at(-1) ?? null, prev = rounds.length > 1 ? rounds.at(-2) : null;
  const cur = raw.at(-1) ?? null, act = raw[0] ?? null;

  // The headline is about the latest round or pool, or before switch-on, everything since it was scheduled.
  const pre = !latest ? { set: launches.filter((l) => l.time >= scheduled), label: `since ${fmtDay(scheduled)} (no fee yet)`, word: `Since ${fmtDay(scheduled)}`, short: `since ${fmtDay(scheduled)}` } : null;
  const head = latest ?? pre;
  const s = latest ? latest.s : score(pre.set, "waiting", pre.label);
  const prevTxt = !prev ? "" : ` The previous ${prev.pooled ? `pool, rounds ${prev.n}–${prev.nTo} (${prev.rate})` : `round, at ${prev.rate}`}: ${prev.final ? prev.title : prev.title.toLowerCase()}.`;

  // The fee row reads the rate history directly: the rate being charged now.
  const fee = { median3h: median(recentB0), n3h: recentB0.length, normal, block0Bps: cur && !isOff(cur) ? cur.rateBps : null };
  const feeRule = { ...pick(R["fee-on"]), metrics: [] };
  if (!cur) {
    feeRule.status = "not-yet";
    feeRule.answer = `No. Non-dev wallets buying in block 0 still pay the normal ${bpsTxt(normal)}${fee.n3h ? ` (median of ${fee.n3h} launches in the last 3 hours)` : ""}.`;
  } else if (isOff(cur)) {
    feeRule.status = "off";
    feeRule.answer = `Switched off ${fmtWhen(cur.start)}: non-dev wallets buying in block 0 pay the normal ${bpsTxt(normal)} again. It was first on ${fmtWhen(act.start)}.`;
  } else {
    feeRule.status = "met";
    const earlier = raw.slice(0, -1).filter((r) => !isOff(r)).map((r) => bpsTxt(r.rateBps));
    const earlierTxt = !earlier.length ? "" : earlier.length > 4 ? ` ${earlier.length} earlier rates, the last three ${earlier.slice(-3).join(", ")}.`
      : ` Earlier rate${earlier.length > 1 ? "s" : ""}: ${earlier.join(", ")}.`;
    feeRule.answer = `Yes, since ${fmtWhen(act.start)}.${raw.length > 1 ? ` In round ${cur.n}, since ${fmtWhen(cur.start)}, non-dev` : " Non-dev"} wallets buying in block 0 pay ${bpsTxt(normal + cur.rateBps)}, against ${bpsTxt(normal)} normally: a Block0 fee of about ${bpsTxt(cur.rateBps)}.${earlierTxt}`;
  }

  // The verdict.
  let state, level, title, text;
  const N = s.N;
  if (base.length < criteria.minBaseline) {
    state = "no-data"; level = "unknown"; title = "Not enough data yet";
    text = `The baseline needs at least ${criteria.minBaseline} sampled launches from before ${fmtDay(scheduled)}; there are ${base.length}.`;
  } else if (!latest) {
    state = "not-yet"; level = "warning"; title = "Not yet";
    text = `The Block0 fee isn't being charged yet: non-dev wallets buying in block 0 still pay the normal ${bpsTxt(normal)}. Day ${day} since it was scheduled.`;
  } else if (latest.off) {
    state = "switched-off"; level = "warning"; title = "Fee switched off";
    text = `Pump.fun's Block0 fee was switched off ${fmtWhen(latest.start)}: non-dev wallets buying in block 0 pay the normal ${bpsTxt(normal)} again.${prevTxt}`;
  } else if (latest.status === "running") {
    state = "too-early"; level = "unknown"; title = "Too early to call";
    const now = bpsTxt(cur.rateBps);
    text = latest.pooled
      ? `The Block0 rate keeps changing: ${latest.rates.length} rates since ${fmtWhen(latest.start)}, now ${now}. A rate that lasts less than ${minDays} days is pooled with the ones after it, so rounds ${latest.n}–${latest.nTo} will be scored together once they cover ${W} days: ${latest.days.toFixed(1)} so far. If ${now} lasts ${minDays} days, it gets its own round.${prevTxt}`
      : latest.n === 1
      ? `The ${latest.rate} Block0 fee switched on ${fmtWhen(latest.start)}. The verdict needs ${W} days of data: ${latest.days.toFixed(1)} so far.`
      : `The Block0 fee changed to ${latest.rate} on ${fmtWhen(latest.start)}, starting round ${latest.n}. The verdict needs ${W} days at the new rate: ${latest.days.toFixed(1)} so far.${prevTxt}`;
  } else {
    ({ state, level, title } = latest);
    const period = latest.cap;
    const fell = `supply sniped in block 0 fell from ${pctTxt(B.s0, 2)} to ${pctTxt(N.s0, 2)} per launch`;
    text = {
      no: `${period}, non-dev wallets still bought ${pctTxt(N.s0, 2)} of a coin's supply in block 0 on average, against ${pctTxt(B.s0, 2)} before. The rule was at most ${pctTxt(T.s0, 2)}.${!latest.pooled && latest.n === 1 ? " Pump.fun said the first rate would be low and would change." : ""}`,
      moved: `${period}, ${fell}, but the buying moved to blocks 1–2: across blocks 0–2 it only went from ${pctTxt(B.s02, 2)} to ${pctTxt(N.s02, 2)}.`,
      partly: `${period}, ${fell} without moving to later blocks, but no more of it is in the open: ${pctTxt(N.h)} of launch buying was still outside the dev wallet, against ${pctTxt(B.h)} before.`,
      yes: `${period}, ${fell}, more of the launch buying was in the open dev wallet, and it didn't move to later blocks.`,
    }[state];
  }

  // A post-length version (well under 280 characters) for X and Telegram, and a longer summary.
  const headline = B.s0 == null ? "" : `Supply sniped in block 0 by non-dev wallets: ${pctTxt(N.s0, 2)} per launch ${head.short}, ${pctTxt(B.s0, 2)} before.`;
  const dayOf = latest ? `${Math.ceil(latest.days) || 1} of ${W}` : "";
  const tail = !latest ? `Day ${day}, fee still 0%.` : latest.off ? ""
    : latest.pooled ? (latest.status === "running" ? `Rate keeps changing: rounds ${latest.n}–${latest.nTo} pooled, day ${dayOf}.` : `Rounds ${latest.n}–${latest.nTo}, pooled.`)
    : latest.status === "running" ? `${raw.length > 1 ? `Round ${latest.n} (${latest.rate} fee), day` : "Day"} ${dayOf}.`
    : raw.length > 1 ? `Round ${latest.n}, ${latest.rate} fee.` : "";
  const short = [`Has pump.fun fixed Block0? ${title}.`, headline, tail].filter(Boolean).join(" ");
  const summary = [`Has pump.fun fixed Block0? ${title}.`, text, headline,
    `Judged against pump.fun's own stated goals, by rules published ${criteria.published} (version ${criteria.version}).`].filter(Boolean).join(" ");

  const pub = (r) => ({ n: r.n, nTo: r.nTo, pooled: r.pooled, rateBps: r.rateBps, rates: r.rates, start: r.start, sig: r.sig, end: r.end,
    windowEnd: r.windowEnd, days: rd(r.days, 1), status: r.status, final: r.final, launches: r.set.length,
    state: r.state, level: r.level, title: r.title, supply0: rd(r.s.N.s0, 2) });
  return {
    state, level, title, text, day, summary, short,
    round: latest ? pub(latest) : null, rounds: rounds.map(pub),
    rateHistory: raw.map((r) => ({ n: r.n, rateBps: r.rateBps, start: r.start, sig: r.sig, off: isOff(r), samples: r.samples })),
    scheduledAt: scheduled, activatedAt: act ? act.start : null, activationSig: act ? act.sig : null,
    windowEnd: latest && !latest.off ? latest.windowEnd : null, daysIn: latest ? rd(latest.days, 1) : 0, complete: !!latest?.final, windowDays: W,
    baseline: span(base), current: { ...span(head.set), label: head.label, word: head.word },
    fee, rules: [feeRule, ...s.rules], criteria: { version: criteria.version, published: criteria.published },
  };
}

// How the launches were sampled, in words, from the collector's settings.
export const sampledTxt = (c) => (!c ? null : c.sample ? `about 1 in ${c.sample} new launches, analysed live` : c.perHour ? `about ${c.perHour} launches an hour, picked evenly` : null);

// The verdict as the API serves it: the local server's /api/verdict and the hosted site's
// api/verdict.json.
export function verdictApi(data, criteria, nowSec) {
  const { summary, ...v } = computeVerdict(data.launches || [], criteria, nowSec);
  return { ...v, summary, dataUpdatedAt: data.updatedAt ?? null, sampled: sampledTxt(data.config) };
}
