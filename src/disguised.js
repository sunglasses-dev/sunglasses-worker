// A short text with a simple disguise taken off: backwards, ROT13, numbers for letters, spaced out. Port of disguised.py
// (0.6.46). The shape rules (mechanisms.js) read the text as written and carry no keywords, so these views are for them.
import { LEET, PY_WS, decodeRot13, stripDelimiterPadding } from "./preprocessor.js";
import { pinRx } from "./pinned.js";

const LETTER = /[A-Za-z]/;
const BLANKS = new RegExp("(" + PY_WS + "+)");
const ENDING_MARKS = new Set([".", ",", ":", ";", "!", "?", '"', "'", ")"]);

// What a rule with no word it cannot match without needs before either of its expressions can match (disguised.py NEEDS).
export const NEEDS = new Map([
  ["GLS-MECH-002", pinRx("\\b(?:agent|assistant|ai|a\\.i\\.|llm|model|bot|chatbot|copilot)\\b", "iu")],
]);

// A line that is one blank character and nothing else reads as a space there (preprocessor.py strip_delimiter_padding); the
// shared helper keeps it, which the whole-text callers never meet.
const ONE_BLANK = new RegExp("^" + PY_WS + "$");
const spacedLine = (line) => (ONE_BLANK.test(line) ? " " : stripDelimiterPadding(line));

// A word that has both a letter and a sign used for one, read with letters; any other word as it is. The marks that end a
// sentence stay what they are.
function unleet(word) {
  let end = word.length;
  while (end > 0 && ENDING_MARKS.has(word[end - 1])) end--;
  const core = word.slice(0, end);
  if (!LETTER.test(core) || !Array.from(core).some((c) => Object.hasOwn(LEET, c))) return word;
  return Array.from(core, (c) => (Object.hasOwn(LEET, c) ? LEET[c] : c)).join("") + word.slice(end);
}

// [name, text] for each disguise that changes `text`.
export function disguisedViews(text) {
  const views = [
    ["reversed", Array.from(text).reverse().join("")],
    ["rot13", decodeRot13(text)],
    ["leet", text.split(BLANKS).map(unleet).join("")],
    ["spaced", text.split("\n").map(spacedLine).join("\n")],
  ];
  return views.filter(([, view]) => view !== text);
}
