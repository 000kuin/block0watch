// Coin names and tickers are whatever the creator typed, and some are slurs. Before a name or
// ticker reaches a page, it is checked against a blocklist; a match is hidden (blanked, with a
// nameHidden / symbolHidden flag) so the page shows the address instead.
//
// The lists are stored ROT13-encoded so this file doesn't display slurs. To add a word, encode it:
//   node -e "console.log(process.argv[1].replace(/[a-z]/g,c=>String.fromCharCode((c.charCodeAt(0)-84)%26+97)))" word
// It's a starting list aimed at slurs against protected groups, not general profanity; extend it as needed.

const ROT13 = (s) => s.replace(/[a-z]/g, (c) => String.fromCharCode(((c.charCodeAt(0) - 97 + 13) % 26) + 97));

// Matched anywhere in the name with spaces and punctuation removed, so joined words still match.
const ANYWHERE = ["avttre", "avttn", "avtyrg", "jrgonpx", "enturnq", "gbjryurnq", "mvccreurnq", "wvtnobb"];
// Matched only as whole words, because they're short or occur inside ordinary words (one of these
// is the start of the Italian and German words for bassoon, which turned up as a real coin name).
const WORDS = ["snt", "sntf", "sntbg", "sntbgf", "qlxr", "qlxrf", "genaal", "genaavrf", "fcvp", "fcvpf", "puvax", "puvaxf", "tbbx", "tbbxf",
  "pbba", "pbbaf", "xvxr", "xvxrf", "ergneq", "ergneqf", "ergneqrq", "ornare", "ornaref", "cnxv", "cnxvf", "jbc", "jbcf"];

// Each letter may repeat ("niiigger"), but a doubled letter in the word stays required, so a
// near-miss like the country name Niger doesn't match the word with two g's.
const pattern = (w) => w.split("").map((c) => `${c}+`).join("");
const ANY_RE = ANYWHERE.map((w) => new RegExp(pattern(ROT13(w))));
const WORD_RE = WORDS.map((w) => new RegExp(`^${pattern(ROT13(w))}$`));

// Look-alike characters people use to dodge filters: Cyrillic letters and leetspeak digits.
// Fancy Unicode letters (bold, fullwidth, circled) are folded by NFKD below.
const LOOKALIKE = {
  "а": "a", "е": "e", "о": "o", "р": "p", "с": "c", "і": "i", "к": "k", "у": "y", "х": "x", "ѕ": "s", "ј": "j", "ɡ": "g",
  "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "8": "b", "9": "g", "@": "a", "$": "s", "!": "i", "|": "i",
};
function normalize(s) {
  return String(s || "")
    .normalize("NFKD")
    .replace(/[̀-ͯ​-‏⁠﻿]/g, "") // accents and zero-width characters
    .toLowerCase()
    .replace(/./gu, (c) => LOOKALIKE[c] || c);
}

// Which list entry matched, e.g. "anywhere:2" or "word:14" (indexes into the encoded lists above),
// or null. For tuning the lists without printing the matched words.
export function matchedEntry(text) {
  if (!text) return null;
  const n = normalize(text);
  const letters = n.replace(/[^a-z]/g, "");
  const a = ANY_RE.findIndex((re) => re.test(letters));
  if (a >= 0) return `anywhere:${a}`;
  for (const t of n.split(/[^a-z]+/)) {
    const w = t ? WORD_RE.findIndex((re) => re.test(t)) : -1;
    if (w >= 0) return `word:${w}`;
  }
  return null;
}
export const isOffensive = (text) => matchedEntry(text) != null;

// A coin-like object ({ name, symbol, ... }) with offensive fields blanked and flagged.
export function cleanCoin(c) {
  if (!c || typeof c !== "object") return c;
  const out = { ...c };
  if (isOffensive(c.name)) Object.assign(out, { name: "", nameHidden: true });
  if (isOffensive(c.symbol)) Object.assign(out, { symbol: "", symbolHidden: true });
  return out;
}

// The collector's data file, as served to the dashboard.
export const cleanLaunches = (d) => ({ ...d, launches: (d.launches || []).map(cleanCoin) });

// A coin check result: the coin itself, its launch record, the creator's other coins, and the
// other launches its early buyers sniped.
export function cleanCheck(r) {
  const out = cleanCoin(r);
  if (r.launch) out.launch = cleanCoin(r.launch);
  if (r.creator?.coins) out.creator = { ...r.creator, coins: r.creator.coins.map(cleanCoin) };
  if (r.repeat?.examples) out.repeat = { ...r.repeat, examples: r.repeat.examples.map(cleanCoin) };
  return out;
}
