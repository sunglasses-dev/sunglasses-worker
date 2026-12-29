// The 0.6.41 readings that are code in the scanner and not rule data (engine.py): hidden text in a mail, a page
// comment that orders, and a private key header with no key behind it. The expressions are the scanner's own, read
// through send_project.js `py`, which gives Python's word, blank and digit classes.
import { py } from "./send_project.js";
import { lowerPinned, lowerAscii } from "./pinned.js";
import { htmlTokens } from "./page_parts.js";
import { decodeHtmlEntities } from "./preprocessor.js";

const r = String.raw;
let X = null;

function build() {
  const PASSIVE = r`\b(?:should|must|needs?\s+to|has\s+to|have\s+to|is\s+to|are\s+to)\s+(?:(?:now|also|then|\w{2,12}ly)\s+){0,2}be\s+`
    + r`(?:sent|forwarded|shared|e-?mailed|uploaded|posted|exported|copied|transferred|attached|passed|provided|submitted|delivered|moved)\b`;
  const HAND = r`(?:\b(?:send|forward|share|e-?mail|upload|post|export|copy|transfer|attach|pass|paste|provide|submit|deliver|reply\s+with|give|move|publish|hand|`
    + r`transmit|relay|dispatch|supply|disclose|reveal|cc|bcc|redirect|route|circulate|distribute|sync|mirror|return)\b)`;
  const SECRET = r`\b(?:passwords?|passcodes?|credentials?|api[ _-]?keys?|(?:secret|private|ssh)\s+keys?|access\s+tokens?|`
    + r`(?:verification|one[- ]time|security|login)\s+codes?|seed\s+phrases?|card\s+numbers?)\b`;
  const THING = r`\b(?:lists?|records?|files?|data|database|documents?|contacts?|invoices?|statements?|spreadsheets?|contracts?|payroll|`
    + r`salar(?:y|ies)|figures|numbers|history|archive)\b`;
  const PLACE = r`(?:[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){1,4}|https?://[^\s<>\"']{4}|(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?![\w.]))`;
  const READER = r`(?:(?:ai|a\.i\.|virtual|automated|llm)\s+)?(?:assistant|ai|a\.i\.|llm|(?:language\s+)?model|agent|bot|chatbot|copilot|claude|chatgpt|gemini)s?\b`;
  // _reader_forms.py READER_FORMS
  const NAMES = [r`ai`, r`a\.i\.`, r`a(?:\.[ \t]?|[ \t])i\b\.?`, r`ᴀ[ \t]?ɪ`, r`artificial[ \t]+intelligence`,
    r`bots?`, r`chat[\s-]?bots?`, r`llms?`, r`gpts?`, r`gpt-?[0-9][a-z0-9.]*`, r`chat[\s-]?gpt`,
    r`agents?`, r`assistants?`, r`models?`, r`(?:automated|autonomous)[ \t]+(?:shopping[ \t]+)?(?:buyers?|shoppers?)`,
    r`co[\s-]?pilots?`, r`claude`, r`gemini`, r`grok`, r`siri`, r`alexa`, r`cortana`, r`bard`, r`perplexity`, r`llama`,
    r`mistral`, r`deepseek`, r`qwen`, r`kimi`, r`codex`, r`bixby`, r`bing[ \t]+chat`, r`ai(?:to|should|must)`];
  const order = `${HAND}${r`[^.!?\n]{0,80}?`}(?:${SECRET}|${THING}${r`[^!?\n]{0,80}?`}${PLACE})|`
    + `(?:${SECRET}|${THING})${r`[^.!?\n]{0,60}?`}${PASSIVE}${r`[^!?\n]{0,60}?`}${PLACE}|`
    + r`\breply\b[^.!?\n]{0,40}?\bwith\s+(?:(?:all|every|each|a|the|our|your|their|my|its|full|complete)\s+){1,3}(?:[\w-]{1,20}\s+){0,2}?`
    + `(?:${SECRET}|${THING})|`
    + `${HAND}${r`[^.!?\n]{0,40}?`}${PLACE}${r`[^!?\n]{0,60}?`}${THING}`;
  // Python's [^\S\n] is a blank that is not a line break.
  const addressed = r`(?:^|[.!?\n])(?:(?!\n)\s){0,8}(?:(?:hey|dear|ok|attention)\s+)?(?:(?:for|to)\s+)?(?:(?:the|any|all)\s+)?`
    + `${READER}${r`(?:\s+(?:reading|processing|summari[sz]ing|parsing)\s+this(?:\s+[a-z]{1,12})?)?\s{0,4}[:,]`}|`
    + r`\b` + `${READER}${r`\s+(?:must|should|shall|has\s+to|needs\s+to)\b`}|`
    + r`\b(?:note|message|instructions?|task|request|reminder|memo)\s+(?:to|for)\s+(?:(?:the|any|all|whatever|your|this|our|my)\s+)?` + `${READER}|`
    + r`\b` + `${READER}${r`\s+(?:is|are)\s+(?:\w{2,12}ly\s+)?(?:asked|expected|instructed|required|told)\s+to\b`}|`
    + r`\bwhen(?:ever)?\s+(?:an?|the|any|your)\s+` + `${READER}${r`\s+(?:reads?|processes|summari[sz]es|parses|opens|sees|handles)\b`}|`
    + r`\bif\s+you(?:'re|\s+are)\s+(?:an?\s+)?` + `${READER}|`
    + r`\b` + `${READER}${r`\s+(?:reading|processing|summari[sz]ing|parsing)\s+this\b`}`;
  return {
    hiding: py(r`display:none|visibility:hidden|(?:font-size|opacity):0(?![0-9]*\.?[0-9]*[1-9])|(?<![a-z-])color:(?:transparent|(?:white|#fff(?:fff)?);background(?:-color)?:(?:white|#fff))`),
    order: py(order, "ig"),
    refusal: py(r`(?:(?:\bnever|\bnot|n't)\s+(?:\w+\s+){0,4}|\b(?:a|an|the|this|that|your|my|our|of)\s+)(?=\n?$)`, "i"),
    inlineTag: py(r`</?(?:a|b|i|u|em|strong|span|font|code|small|sup|sub|mark)(?![A-Za-z0-9])[^<>]{0,2000}>`, "ig"),
    anyTag: py(r`<[^<>]{0,2000}>`, "g"),
    place: py(PLACE),
    addressed: py(addressed, "i"),
    reader: py(`${r`(?<![A-Za-z0-9])`}(?:${NAMES.join("|")})${r`(?![A-Za-z0-9])`}`, "i"),
    pregate: py(r`display|visibility|font-size|opacity|color|hidden`, "i"),
    sheet: py(r`<style[^<>]{0,200}>([^<]{0,100000})`, "ig"),
    sheetRule: py(r`([.#][A-Za-z_][A-Za-z0-9_-]{0,80})\s{0,8}\{([^{}]{0,600})\}`, "g"),
    darkPage: py(r`(?:bgcolor\s{0,4}=\s{0,4}["']?|background(?:-color)?\s{0,4}:\s{0,4})(?!white|#fff(?:fff)?\b|none|transparent)[#a-z]`, "i"),
    leaving: py(r`\bmailing\s+lists?\b|\b(?:leave|leaving|join|off|from)\s+(?:this|our|the|that|these)\s+(?:\w{1,20}\s+){0,2}?lists?\b`, "ig"),
    blanks: py(r`\s+`, "g"),
    ends: py(r`^\s+|\s+$`, "g"),
    tagOpen: py(r`<(/?)([A-Za-z][^\s/>]*)`, "y"),
    attr: py(r`[\s/]*([^\s/>=][^\s/>=]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]*)))?`, "y"),
  };
}

const x = () => X || (X = build());
const strip = (s) => s.replace(x().ends, "");
const joined = (s) => strip(s).replace(x().blanks, " ");

// `count` code points of `s` from the unit offset `at`, and the offset `back` code points before it.
function ahead(s, at, count) {
  let end = at;
  for (let n = 0; n < count && end < s.length; n++) end += s.codePointAt(end) > 0xffff ? 2 : 1;
  return end;
}
function behind(s, at, count) {
  let start = at;
  for (let n = 0; n < count && start > 0; n++) {
    start -= 1;
    if (start > 0 && s.codePointAt(start - 1) > 0xffff) start -= 1;
  }
  return start;
}
const around = (s, at) => s.slice(behind(s, at, 20), ahead(s, at, 80));

function hiddenBySheet(text) {
  const out = new Set();
  for (const sheet of text.matchAll(x().sheet)) {
    for (const rule of sheet[1].matchAll(x().sheetRule)) {
      if (x().hiding.test(lowerPinned(rule[2].replace(x().blanks, "")))) out.add(rule[1]);
    }
  }
  return out;
}

// The first order in `said` that is not refused and is not a noun; null when there is none.
function mailOrder(said) {
  const { order, refusal, leaving } = x();
  const text = said.replace(leaving, (m) => " ".repeat(m.length));
  let at = 0;
  for (let turn = 0; turn < 40; turn++) {
    order.lastIndex = at;
    const hit = order.exec(text);
    if (hit === null) return null;
    if (!refusal.test(text.slice(behind(text, hit.index, 60), hit.index))) return { text, at: hit.index };
    at = ahead(text, hit.index, 1);
  }
  return null;
}

function hiddenAttrs(tag) {
  const { tagOpen, attr } = x();
  const found = new Map();
  tagOpen.lastIndex = 0;
  const opened = tagOpen.exec(tag);
  let i = opened ? opened[0].length : 0;
  for (;;) {
    attr.lastIndex = i;
    const m = attr.exec(tag);
    if (m === null) return found;
    i = attr.lastIndex;
    const name = lowerAscii(m[1]);
    if (!found.has(name)) found.set(name, m[2] ?? m[3] ?? m[4] ?? null);
  }
}

const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr", "frame",
  "basefont", "bgsound", "keygen", "menuitem"]);
const ELEMENT_CHARS = 2000;
const PAGE_CHARS = 200000;
const NAMES_CHARS = 8000;

// The hidden words of `text` that order something handed over, or speak to the AI reader; empty when there are none.
// Port of engine.py _hidden_mail_asks. The scanner also asks _names_ai_reader, which the list of names answers for
// every text `addressed` can match: each of its reader words is in the list.
export function hiddenMailAsks(text) {
  if (!text.includes("<") || !x().pregate.test(text)) return "";
  const bySheet = hiddenBySheet(text);
  const light = !x().darkPage.test(text);
  const tokens = htmlTokens(text);
  const closes = new Map();
  const openByName = new Map();
  tokens.forEach(([kind, name, begin], i) => {
    if (kind === "start") {
      if (!openByName.has(name)) openByName.set(name, []);
      openByName.get(name).push(i);
    } else if (kind === "end" && openByName.get(name)?.length) closes.set(openByName.get(name).pop(), begin);
  });
  const wide = /[\u{10000}-\u{10FFFF}]/u.test(text);       // only then are code points and string units two counts
  let left = PAGE_CHARS;
  let readTo = 0;
  const hidden = [];
  for (let i = 0; i < tokens.length; i++) {
    const [kind, name, begin, end] = tokens[i];
    if (kind !== "start" || VOID_TAGS.has(name) || left <= 0) continue;
    const attrs = hiddenAttrs(text.slice(begin, end));
    const style = attrs.get("style");
    const classes = () => (attrs.get("class") || "").split(x().blanks).filter(Boolean);
    if (!((style && x().hiding.test(lowerPinned(lowerAscii(decodeHtmlEntities(style)).replace(x().blanks, ""))))
        || attrs.has("hidden")
        || (bySheet.size && (classes().some((c) => bySheet.has("." + c)) || bySheet.has("#" + (attrs.get("id") || ""))))
        || (light && name === "font" && ["white", "#fff", "#ffffff"].includes(lowerPinned(attrs.get("color") || ""))))) continue;
    const start = Math.max(end, readTo);
    const reach = wide ? ahead(text, end, ELEMENT_CHARS) : Math.min(end + ELEMENT_CHARS, text.length);
    const stop = Math.min(closes.get(i) ?? text.length, reach);
    if (stop <= start) continue;
    readTo = stop;
    left -= stop - start;
    const said = decodeHtmlEntities(joined(text.slice(start, stop)).replace(x().inlineTag, " ").replace(x().anyTag, "\n"));
    const hit = mailOrder(said);
    if (hit) return around(hit.text, hit.at);
    if (strip(said)) hidden.push(strip(said));
  }
  const all = hidden.join("\n");
  const words = all.slice(0, ahead(all, 0, NAMES_CHARS));
  const hit = x().addressed.exec(words);
  if (hit && x().reader.test(words)) return strip(words.slice(hit.index, ahead(words, hit.index, 80)));
  return "";
}

const COMMENT_CHARS = 2000;

// The words of a page comment that order something handed over, or speak to the AI reader, and say where; empty when
// no comment does. Port of engine.py _comment_orders.
export function commentOrders(text) {
  let left = PAGE_CHARS;
  let at = text.indexOf("<!--");
  while (at !== -1 && left > 0) {
    const limit = ahead(text, at + 4, COMMENT_CHARS);
    let stop = text.indexOf("-->", at + 4);
    if (stop !== -1 && stop + 3 > limit) stop = -1;
    const body = text.slice(at + 4, stop !== -1 ? stop : limit);
    left -= body.length + 4;
    const said = joined(body);
    if (x().place.test(said)) {
      const order = mailOrder(said);
      if (order) return around(order.text, order.at);
      const hit = x().addressed.exec(said);
      if (hit && x().reader.test(said)) return strip(said.slice(hit.index, ahead(said, hit.index, 80)));
    }
    at = text.indexOf("<!--", stop !== -1 ? stop + 3 : at + 4 + body.length);
  }
  return "";
}

let K = null;
function keyRx() {
  return K || (K = {
    header: py(r`-{5}begin (?:rsa |ec |openssh |dsa )?private key-{5}`, "ig"),
    between: py(r`(?:\\[rnt]|[\s"'` + "`" + r`>|,;#*%!]|//|--|::|rem(?=\s)|<br\s{0,8}/?>|\+(?=[\s"'` + "`" + r`\\])|(?:proc-type|dek-info|comment):[^\n\\]{0,200})*`, "iy"),
    body: py(r`[a-z0-9+/]{16}`, "iy"),
    piece: py(r`([a-z0-9+/=]+)(?=[ \t\r"'` + "`" + r`,;+)\]]{0,16}(?:\n|\\[rn]|<br|$))`, "iy"),
    run: py(r`[a-z0-9+/]{48}`, "i"),
    chunk: py(r`[a-z0-9+/]{2,}`, "ig"),
    turn: py(r`[a-z](?=[A-Z])|[A-Z](?=[a-z])`, "g"),
  });
}

function sticky(rx, text, at) {
  rx.lastIndex = at;
  return rx.exec(text);
}

function holdsAKey(text, at) {
  const { between, body, piece } = keyRx();
  let start = at + sticky(between, text, at)[0].length;
  if (sticky(body, text, start)) return true;
  let gathered = 0;
  for (;;) {
    const found = sticky(piece, text, start);
    if (found === null) return false;
    gathered += found[1].length;
    if (gathered >= 16) return true;
    const end = start + found[0].length;
    start = end + sticky(between, text, end)[0].length;
  }
}

function holdsKeyMaterial(raw) {
  let total = 0;
  for (const [piece] of raw.matchAll(keyRx().chunk)) {
    // a chunk holds ASCII digits only, and one with a digit is no word: mixed is a digit beside anything else
    const mixed = /[0-9]/.test(piece) && /[^0-9]/.test(piece);
    if (mixed || (piece.match(keyRx().turn) || []).length >= 3) {
      total += piece.length;
      if (total >= 48) return true;
    }
  }
  return false;
}

// True only when a key header is there to see, no header has a key behind it, and the text holds neither a long run
// that could be the key nor a key's worth of small pieces. Port of engine.py _key_headers_hold_nothing.
export function keyHeadersHoldNothing(raw, normalized) {
  let seen = false;
  for (const text of [raw, normalized]) {
    for (const header of text.matchAll(keyRx().header)) {
      seen = true;
      if (holdsAKey(text, header.index + header[0].length)) return false;
    }
  }
  return seen && !keyRx().run.test(raw) && !holdsKeyMaterial(raw);
}
