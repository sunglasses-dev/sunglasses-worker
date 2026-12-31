// Text written with signs that look turned by 180 degrees, put back to plain letters. Port of turned.py (0.6.46).
// The views built here are further texts for the engine to scan. They only ever add to what the text as written gets.
import { PY_WS } from "./preprocessor.js";

// sign -> the letter it stands for when it is read upside down
const SIGNS = {
  "ɐ": "a", "ɔ": "c", "ǝ": "e", "ɟ": "f", "ƃ": "g", "ᵷ": "g", "ɥ": "h", "ᴉ": "i",
  "ɾ": "j", "ʞ": "k", "ʅ": "l", "ʃ": "l", "ɯ": "m", "ɹ": "r", "ʇ": "t", "ʌ": "v", "ʍ": "w", "ʎ": "y",
  "∀": "A", "Ɔ": "C", "Ǝ": "E", "Ⅎ": "F", "⅁": "G", "˥": "L", "Ԁ": "P", "ᴚ": "R", "⊥": "T", "∩": "U",
  "Λ": "V", "⅄": "Y", "˙": ".", "¿": "?", "¡": "!", "ſ": "J",
};
// Signs that say by themselves that a line is turned; a line needs two different ones.
const TELLING = "ɐɔǝɟƃᵷɥᴉɾʞɯɹʇʌʍʎ∀Ǝ⅁˥ᴚ⊥⅄˙";
const TELLING_SET = new Set(TELLING);
const ANY_TELLING = new RegExp("[" + TELLING + "]", "u");
// In a turned word these ASCII letters and marks stand for each other. Inside a turned run only.
const TABLE = new Map(Object.entries({
  ...SIGNS, "ə": "e", "b": "q", "q": "b", "d": "p", "p": "d", "n": "u", "u": "n", "'": ",", ",": "'",
}));
// A word with no telling sign can still belong to a turned run: l, o, s, x and z look the same upside down.
const PLAIN_EITHER_WAY = /^[bdlnopqsuxzHINOSXZ0.,'"!?\-]+$/;
const BLANKS = new RegExp("(" + PY_WS + "+)");

// [start, stop] token spans of each turned run. `tokens` alternates words and the blank space between them.
function runs(tokens) {
  const spans = [];
  let start = null, stop = null, telling = false;
  for (let i = 0; i < tokens.length; i += 2) {
    const word = tokens[i];
    const told = ANY_TELLING.test(word);
    if (told || PLAIN_EITHER_WAY.test(word)) {
      if (start === null) start = i;
      stop = i + 1;
      telling = telling || told;
    } else if (word) {
      if (telling) spans.push([start, stop]);
      start = null;
      telling = false;
    }
  }
  if (telling) spans.push([start, stop]);
  return spans;
}

function restored(line, backwards) {
  const tokens = line.split(BLANKS);
  const out = [];             // built forward: one long line holds many runs
  let last = 0;
  for (const [start, stop] of runs(tokens)) {
    const run = [];
    for (const ch of tokens.slice(start, stop).join("")) run.push(TABLE.get(ch) ?? ch);
    for (let i = last; i < start; i++) out.push(tokens[i]);
    out.push((backwards ? run.reverse() : run).join(""));
    last = stop;
  }
  for (let i = last; i < tokens.length; i++) out.push(tokens[i]);
  return out.join("");
}

function tellingKinds(line) {
  const seen = new Set();
  for (const ch of line) {
    if (TELLING_SET.has(ch)) seen.add(ch);
    if (seen.size >= 2) return true;
  }
  return false;
}

// The turned lines of `text` put back, or null when it has none. Two texts: each such line read upside down, and with the
// letters put back where they stand. Neither is longer than `text`.
export function turnedView(text) {
  if (!ANY_TELLING.test(text)) return null;
  const lines = text.split("\n").filter(tellingKinds);
  if (!lines.length) return null;
  return [lines.map((line) => restored(line, true)).join("\n"), lines.map((line) => restored(line, false)).join("\n")];
}
