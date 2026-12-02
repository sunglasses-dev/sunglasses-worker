// A page cut into the parts an agent reads. Port of sunglasses/page_parts.py and of the tokenizer of engine.py
// (_html_tokens) of the 0.6.30 cut.
//
// The page is cut with the tokenizer below (linear in the length of the page: every step moves forward by a find),
// so a hostile page costs the same per byte as an ordinary one. Nothing outside the tag syntax is dropped:
//  * the text flow is read in two forms ("text" and, when the page has block edges, "textflat"): text nodes in
//    document order (the content of noscript, template, title and textarea included). An inline tag adds nothing, so
//    a word split by a bold tag stays one word. In the first form a block tag, a list item, a table cell and a line
//    break add a new line, in the second one space;
//  * a tag whose name is no known HTML, SVG or MathML element stays in the text flow as written;
//  * a third form ("textlinks") when the page has a link with an address: the address stands right behind the words;
//  * every attribute value is its own part; every comment, declaration, processing instruction is its own part;
//  * every script and style body is its own part (a script that holds data is "scriptdata");
//  * a tag that never ends is kept whole as a part ("tail");
//  * a link with rel stylesheet whose address is a data URI of type text/css is decoded: one more part ("sheet");
//  * the start tags in document order are one more part ("tags").
// A text with no tag in it is not cut (cutPage returns null) and is read as one string.
// Indexes are UTF-16 units here; the windows of the scanner (160 characters) are walked in code points.
import { PY_SPACE, pyStrip } from "./py_text.js";
import { cpBack, cpFwd } from "./negation.js";
import { decodeHtmlEntities, VIEW_SEP } from "./preprocessor.js";
import { lowerPinned, pinRx } from "./pinned.js";

const SP = PY_SPACE;
const WORD = "\\p{L}\\p{N}_";
const KNOWN = new Set(["a", "abbr", "acronym", "address", "altglyph", "altglyphdef", "altglyphitem", "animate", "animatecolor", "animatemotion", "animatetransform", "annotation", "annotation-xml", "applet", "area", "article", "aside", "audio", "b", "base", "basefont", "bdi", "bdo", "bgsound", "big", "blink", "blockquote", "body", "br", "button", "canvas", "caption", "center", "circle", "cite", "clippath", "code", "col", "colgroup", "color-profile", "command", "content", "cursor", "data", "datalist", "dd", "defs", "del", "desc", "details", "dfn", "dialog", "dir", "discard", "div", "dl", "dt", "element", "ellipse", "em", "embed", "feblend", "fecolormatrix", "fecomponenttransfer", "fecomposite", "feconvolvematrix", "fediffuselighting", "fedisplacementmap", "fedistantlight", "fedropshadow", "feflood", "fefunca", "fefuncb", "fefuncg", "fefuncr", "fegaussianblur", "feimage", "femerge", "femergenode", "femorphology", "feoffset", "fepointlight", "fespecularlighting", "fespotlight", "fetile", "feturbulence", "fieldset", "figcaption", "figure", "filter", "font", "font-face", "font-face-format", "font-face-name", "font-face-src", "font-face-uri", "footer", "foreignobject", "form", "frame", "frameset", "g", "glyph", "glyphref", "h1", "h2", "h3", "h4", "h5", "h6", "hatch", "hatchpath", "head", "header", "hgroup", "hkern", "hr", "html", "i", "iframe", "image", "img", "input", "ins", "isindex", "kbd", "keygen", "label", "legend", "li", "line", "lineargradient", "link", "listing", "maction", "main", "maligngroup", "malignmark", "map", "mark", "marker", "marquee", "mask", "math", "menclose", "menu", "menuitem", "merror", "mesh", "meshgradient", "meshpatch", "meshrow", "meta", "metadata", "meter", "mfenced", "mfrac", "mglyph", "mi", "mlabeledtr", "mlongdiv", "mmultiscripts", "mn", "mo", "mover", "mpadded", "mpath", "mphantom", "mprescripts", "mroot", "mrow", "ms", "mscarries", "mscarry", "msgroup", "msline", "mspace", "msqrt", "msrow", "mstack", "mstyle", "msub", "msubsup", "msup", "mtable", "mtd", "mtext", "mtr", "multicol", "munder", "munderover", "nav", "nextid", "nobr", "noembed", "noframes", "noscript", "object", "ol", "optgroup", "option", "output", "p", "param", "path", "pattern", "picture", "plaintext", "polygon", "polyline", "portal", "pre", "progress", "q", "radialgradient", "rb", "rect", "rp", "rt", "rtc", "ruby", "s", "samp", "script", "search", "section", "select", "semantics", "set", "shadow", "slot", "small", "solidcolor", "source", "spacer", "span", "stop", "strike", "strong", "style", "sub", "summary", "sup", "svg", "switch", "symbol", "table", "tbody", "td", "template", "text", "textarea", "textpath", "tfoot", "th", "thead", "time", "title", "tr", "track", "tref", "tspan", "tt", "u", "ul", "unknown", "use", "var", "video", "view", "vkern", "wbr", "xmp"]);
const BLOCK = new Set(["address", "article", "aside", "blockquote", "body", "br", "caption", "dd", "details", "dialog", "div", "dl", "dt", "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hgroup", "hr", "html", "legend", "li", "main", "menu", "nav", "ol", "optgroup", "option", "p", "pre", "section", "summary", "table", "tbody", "td", "tfoot", "th", "thead", "tr", "ul"]);
const BODIES = new Set(["script", "style"]);
const RAW_TAGS = new Set(["script", "style", "textarea", "title", "iframe", "xmp", "noembed", "noframes", "noscript"]);
const TAGISH = /<[A-Za-z!/?]/;
const SPACES = /[ \t\r\f\v]+/g;
const LINES = new RegExp(`[ \\t\\r\\f\\v]*\\n[${SP}]*`, "g");
const ELEMENT = pinRx(`(?<![${WORD}])on[a-z]+[${SP}]*=|javascript:|^<[${SP}]*(?:iframe|script|form|link)(?![${WORD}])`, "iu");
const HANDLER = pinRx(`(?<![${WORD}])on[a-z]+[${SP}]*=|javascript:`, "iu");
const WINDOW = 160;
const HREF = pinRx(`(?<![${WORD}])href[${SP}]*=[${SP}]*(?:"([^"]*)"|'([^']*)'|([^${SP}>"']+))`, "iu");
const PINNED = pinRx(`^<[${SP}]*(?:meta|link)(?![${WORD}])[^>]*(?:msapplication|browserconfig|mask-icon|pinned)`, "iu");
const TYPE = pinRx(`(?<![${WORD}])type[${SP}]*=[${SP}]*(?:"([^"]*)"|'([^']*)'|([^${SP}>"']+))`, "iu");
const CODE_TYPES = ["javascript", "ecmascript", "module", "jscript", "livescript", "babel", "jsx"];
const VALUE = new RegExp(`=[${SP}]*(?:"([^"]*)"|'([^']*)'|([^${SP}>"']+))`, "gu");
const ATTR = pinRx(`(?<![${WORD}])([a-zA-Z_:][-${WORD}:.]*)[${SP}]*=[${SP}]*(?:"([^"]*)"|'([^']*)'|([^${SP}>"']+))`, "gu");
const DATA_CSS = pinRx(`^[${SP}]*data:text/css[${SP}]*((?:;[^,;]*)*),([\\s\\S]*)$`, "iu");
const ANY_SPACE = new RegExp(`[${SP}]`);

// The caps sit well above what real pages hold: the page with the most different parts that hold white space has a
// thousand of them, and the page with the most one-token parts has three thousand.
export const WHITESPACE_CAP = 10000;
export const TOKEN_CAP = 5000;
export const CHUNK = 16000;
export const SHEET_CAP = 400000;

const TAG_OPEN = new RegExp(`<(/?)([A-Za-z][^${SP}/>]*)`, "y");
const TAG_STEP = new RegExp(`=[${SP}]*["']|>`, "g");

const firstSet = (groups) => groups.find((g) => g !== undefined && g !== null);
const lastCp = (s, n) => s.slice(cpBack(s, s.length, n));

function dataSheet(startTag) {
  const attrs = new Map();
  for (const found of startTag.matchAll(ATTR)) {
    const name = lowerPinned(found[1]);
    if (!attrs.has(name)) attrs.set(name, firstSet(found.slice(2)));
  }
  if (!lowerPinned(attrs.get("rel") || "").split(new RegExp(`[${SP}]+`)).includes("stylesheet")) return null;
  const match = DATA_CSS.exec(decodeHtmlEntities(attrs.get("href") || ""));
  if (!match) return null;
  const params = match[1].split(";").map((p) => lowerPinned(pyStrip(p))).filter((p) => p);
  const charset = params.filter((p) => p.startsWith("charset=")).map((p) => p.slice(8));
  if (charset.length && !["utf-8", "utf8", "us-ascii", "ascii"].includes(charset[0].replace(/^["']+|["']+$/g, ""))) return null;
  try {
    let bytes;
    if (params.includes("base64")) {
      const payload = match[2].split(new RegExp(`[${SP}]+`)).join("");
      // base64.b64decode(..., validate=True): the alphabet only, padding at the end, no group of one character.
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(payload) || payload.replace(/=+$/, "").length % 4 === 1) return null;
      const padded = payload + "=".repeat((4 - (payload.length % 4)) % 4);
      if (padded.length % 4 !== 0) return null;
      bytes = Buffer.from(padded, "base64");
    } else {
      bytes = pyUnquoteToBytes(match[2]);
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

// urllib.parse.unquote_to_bytes: a percent escape with two hex digits is one byte, anything else stays.
function pyUnquoteToBytes(text) {
  const out = [];
  const enc = new TextEncoder();
  for (let i = 0; i < text.length;) {
    if (text[i] === "%" && /^[0-9a-fA-F]{2}$/.test(text.slice(i + 1, i + 3))) {
      out.push(parseInt(text.slice(i + 1, i + 3), 16));
      i += 3;
    } else {
      const cp = text.codePointAt(i);
      const ch = String.fromCodePoint(cp);
      for (const b of enc.encode(ch)) out.push(b);
      i += ch.length;
    }
  }
  return Uint8Array.from(out);
}

// (units, over) for the list of parts. A part that holds white space is always scanned alone, so a page cannot put a
// word in front of its own order from outside it. A part that is one token cannot carry a guard phrase, so the
// one-token parts past TOKEN_CAP are packed, in order and by kind, into chunks of at most CHUNK characters with a new
// line between. A part with the same text as an earlier one (both code or both not) is kept once. `over` is true when
// the page holds more different parts with white space than WHITESPACE_CAP.
export function packParts(parts) {
  const seen = new Set();
  const out = [];
  let spaced = 0;
  let singles = 0;
  const chunks = new Map();
  const done = [];
  for (const [kind, text] of parts) {
    const key = ((kind === "script" || kind === "style" || kind === "sheet") ? "c" : "p") + text;
    if (seen.has(key)) continue;
    seen.add(key);
    if (ANY_SPACE.test(pyStrip(text))) {
      spaced++;
      if (spaced > WHITESPACE_CAP) return [[], true];
      out.push([kind, text]);
      continue;
    }
    singles++;
    if (singles <= TOKEN_CAP) {
      out.push([kind, text]);
      continue;
    }
    let held = chunks.get(kind);
    if (!held) chunks.set(kind, (held = [[], 0]));
    if (held[0].length && held[1] + cpLen(text) + 1 > CHUNK) {
      done.push([kind, held[0].join("\n")]);
      held[0] = [];
      held[1] = 0;
    }
    held[0].push(text);
    held[1] += cpLen(text) + 1;
  }
  for (const [kind, held] of chunks) if (held[0].length) done.push([kind, held[0].join("\n")]);
  return [out.concat(done), false];
}
const cpLen = (s) => { let n = 0; for (const _ of s) n++; return n; };

function bodyKind(name, startTag) {
  if (name !== "script") return name;
  const found = TYPE.exec(startTag);
  if (!found) return "script";
  const kind = lowerPinned(pyStrip(firstSet(found.slice(1))));
  if (!kind || CODE_TYPES.some((c) => kind.includes(c))) return "script";
  return "scriptdata";
}

// The tags of `text` as this tokenizer reads them (the cases of the HTML standard named in the comments, not a full
// parser), in order: a list of [kind, name, start, end] with kind "start", "end" or "other" (comment, declaration, raw
// text, a tag that never ends). Every step moves the position forward (by a find), so the loop ends.
export function htmlTokens(text) {
  const tokens = [];
  const n = text.length;
  let i = 0;
  // Where the next "-->" and the next "--!>" stand, looked up again only once the page has moved past them
  // (-1 stays -1: nothing is left to find).
  let bareClose = -2;
  let bangClose = -2;
  for (;;) {
    i = text.indexOf("<", i);
    if (i === -1) return tokens;
    if (text.startsWith("<!--", i)) {
      // HTML standard, "comment start" states: "<!-->" and "<!--->" are whole comments, and a comment ends at "-->" or "--!>".
      let end;
      if (text.startsWith(">", i + 4)) end = i + 5;
      else if (text.startsWith("->", i + 4)) end = i + 6;
      else {
        if (bareClose !== -1 && bareClose < i + 4) bareClose = text.indexOf("-->", i + 4);
        if (bangClose !== -1 && bangClose < i + 4) bangClose = text.indexOf("--!>", i + 4);
        const j = bareClose;
        const k = bangClose;
        if (j === -1 && k === -1) end = n;
        else if (k === -1 || (j !== -1 && j < k)) end = j + 3;
        else end = k + 4;
      }
      tokens.push(["other", "", i, end]);
      i = end;
      continue;
    }
    if (text.startsWith("<!", i) || text.startsWith("<?", i)) {
      const j = text.indexOf(">", i);
      const end = j === -1 ? n : j + 1;
      // A CDATA section is text up to "]]>" inside svg or math and a bogus comment up to the first ">" elsewhere: the
      // tokenizer cannot tell which, so it names the token.
      tokens.push(["other", text.startsWith("<![CDATA[", i) ? "cdata" : "", i, end]);
      i = end;
      continue;
    }
    TAG_OPEN.lastIndex = i;
    const opened = TAG_OPEN.exec(text);
    if (opened === null) {
      i += 1;
      continue;
    }
    let j = TAG_OPEN.lastIndex;
    let end = null;
    for (;;) {
      TAG_STEP.lastIndex = j;
      const step = TAG_STEP.exec(text);
      if (step === null) break;
      if (step[0] === ">") {
        end = TAG_STEP.lastIndex;
        break;
      }
      const close = text.indexOf(step[0][step[0].length - 1], TAG_STEP.lastIndex);
      if (close === -1) break;
      j = close + 1;
    }
    const name = lowerPinned(opened[2]);
    if (end === null) {
      tokens.push(["other", name, i, n]);
      return tokens;
    }
    tokens.push([opened[1] ? "end" : "start", name, i, end]);
    i = end;
    if (!opened[1] && name === "plaintext") {
      if (i < n) tokens.push(["other", name, i, n]);
      return tokens;
    }
    if (!opened[1] && RAW_TAGS.has(name)) {
      // The scanner ignores case with the pairs of its interpreter, so the letter i of a name also stands for the dotless i and the dotted capital I.
      const raw = new RegExp(`</${name.replace(/i/g, "[i\u0131\u0130]")}(?![^${SP}/>])`, "giu");
      raw.lastIndex = i;
      const found = raw.exec(text);
      const stop = found === null ? n : found.index;
      if (stop > i) tokens.push(["other", name, i, stop]);
      i = stop;
    }
  }
}

// Where markup stood in the text flow ("text" part): a tag, a comment, a processing instruction, a declaration or a body
// that is not read as text. offsets() are places in the normalized text flow, the place of the character that follows
// the markup; they are worked out when asked for (a rule asks only when a forbidding word stands near a match).
export class Marks {
  constructor(flow, index, lined = "") {
    this.flow = flow;
    this.index = index;
    this._offsets = null;
    this.lined = lined;
    this.linedLower = lowerPinned(lined);
  }

  offsets() {
    if (this._offsets === null) {
      const lengths = [0];
      for (const piece of this.flow) lengths.push(lengths[lengths.length - 1] + piece.length);
      let places = [...new Set(this.index.map((i) => lengths[i]))].sort((a, b) => a - b);
      let raw = this.flow.join("");
      for (const [rx, keep] of [[SPACES, " "], [LINES, "\n"]]) {
        const runs = [];
        for (const m of raw.matchAll(rx)) runs.push([m.index, m.index + m[0].length, 1]);
        const starts = runs.map((r) => r[0]);
        const cut = [0];
        for (const [a, b, k] of runs) cut.push(cut[cut.length - 1] + (b - a) - k);
        places = places.map((at) => Marks.shift(at, runs, starts, cut));
        raw = raw.replace(rx, keep);
      }
      const lead = raw.length - raw.replace(new RegExp(`^[${SP}]+`), "").length;
      this._offsets = [...new Set(places.map((at) => Math.max(at - lead, 0)))].sort((a, b) => a - b);
    }
    return this._offsets;
  }

  static shift(at, runs, starts, cut) {
    // bisect.bisect_right(starts, at) - 1
    let lo = 0;
    let hi = starts.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (at < starts[mid]) hi = mid;
      else lo = mid + 1;
    }
    const i = lo - 1;
    if (i >= 0 && at < runs[i][1]) return runs[i][0] - cut[i] + (at > runs[i][0] ? 1 : 0);
    return at - cut[i + 1];
  }
}

// The parts of `text` as a list of [kind, text], or null when `text` holds no tag. `marks`, a Map, gets the markup
// places of the text flow (a Marks object) under the text of each part that holds the flow.
// `kind` is one of "text" (the text flow), "textflat", "attr", "comment", "decl", "pi", "cdata", "script" (code),
// "scriptdata" (json, ld+json, importmap, a text/ template), "style", "sheet", "tags", "textlinks" or "tail".
export function cutPage(text, tokens = null, marks = null) {
  if (!TAGISH.test(text)) return null;
  if (tokens === null) tokens = htmlTokens(text);
  const flow = [];
  const atMark = [];           // the length of the flow at each piece of markup (a place in the flow)
  const flat = [];             // the same text flow with a block edge as one space, not a new line
  const other = [];
  const tags = [];
  let last = 0;
  let run = "";                // the last words of the text flow, kept for an element that can be an injection
  let previous = null;
  const sheets = [];
  let sheetChars = 0;
  const links = [];            // the address of each open link, so it can stand right behind the link's words
  const inserts = [];          // [place in the flow, address] for the form of the text flow that has them
  for (const token of tokens) {
    const [kind, name, start, end] = token;
    if (start > last) {
      const piece = text.slice(last, start);
      flow.push(piece);
      flat.push(piece);
      run = lastCp(run + lastCp(piece, WINDOW), WINDOW);
    }
    last = Math.max(last, end);
    const seg = text.slice(start, end);
    if (marks !== null && !((kind === "start" || kind === "end") && !KNOWN.has(name))) atMark.push(flow.length);
    if (kind === "start" || kind === "end") {
      const before = run;      // the words before this tag, without the tag itself
      if (!KNOWN.has(name)) {
        flow.push(seg);        // a forged tag or a placeholder: text, as written
        flat.push(seg);
        run = lastCp(run + lastCp(seg, WINDOW), WINDOW);
      }
      if (name === "a" || name === "area") {
        if (kind === "start") {
          const found = HREF.exec(seg);
          const address = found ? firstSet(found.slice(1)) : "";
          if (name === "area") {
            if (address) inserts.push([flow.length, " " + address]);
          } else {
            links.push(address);
          }
        } else if (name === "a" && links.length) {
          const address = links.pop();
          if (address) inserts.push([flow.length, " " + address]);
        }
      }
      if (kind === "start") {
        if (PINNED.test(seg)) {
          tags.push(before + seg + text.slice(end, cpFwd(text, end, WINDOW)));   // the words before it too: a defusing sentence
        } else {
          tags.push(HANDLER.test(seg) ? text.slice(cpBack(text, start, WINDOW), end) : ELEMENT.test(seg) ? before + seg : seg);
        }
      }
      if (BLOCK.has(name)) {
        flow.push("\n");
        flat.push(" ");
      }
      for (const value of seg.matchAll(VALUE)) other.push(["attr", firstSet(value.slice(1))]);
      if (kind === "start" && name === "link" && lowerPinned(seg).includes("data:")) {
        const sheet = dataSheet(seg);
        if (sheet && sheetChars + cpLen(sheet) <= SHEET_CAP) {
          sheetChars += cpLen(sheet);
          sheets.push(["sheet", sheet]);
        }
      }
    } else if (seg.startsWith("<!--")) {
      let body = seg.slice(4);
      for (const closer of ["-->", "--!>"]) {
        if (body.endsWith(closer)) {
          body = body.slice(0, body.length - closer.length);
          break;
        }
      }
      if (pyStrip(body)) other.push(["comment", seg]);   // as written, opener and closer included: a rule can anchor on them
    } else if (BODIES.has(name) && previous !== null && previous[0] === "start" && previous[1] === name && previous[3] === start) {
      other.push([bodyKind(name, text.slice(previous[2], previous[3])), seg]);   // the body of a script or a style
    } else if (name && previous !== null && previous[0] === "start" && previous[1] === name && previous[3] === start) {
      flow.push(seg);          // noscript, title, textarea and the like: text
      flat.push(seg);
    } else if (seg.startsWith("<![CDATA[")) {
      other.push(["cdata", seg.endsWith("]]>") ? seg.slice(9, seg.length - 3) : seg.slice(9)]);
    } else if (seg.startsWith("<?")) {
      other.push(["pi", seg.endsWith(">") ? seg.slice(2, seg.length - 1) : seg.slice(2)]);
    } else if (seg.startsWith("<!")) {
      other.push(["decl", seg.endsWith(">") ? seg.slice(2, seg.length - 1) : seg.slice(2)]);
    } else {
      other.push(["tail", seg]);   // a tag that never ends
    }
    previous = token;
  }
  if (last < text.length) {
    flow.push(text.slice(last));
    flat.push(text.slice(last));
  }
  const tidy = (s) => pyStrip(s.replace(SPACES, " ").replace(LINES, "\n"));
  const body = tidy(flow.join(""));
  const parts = body ? [["text", body]] : [];
  // The same flow with a block edge as a space: a sentence the page splits over divs, a line break or list items is
  // one sentence to a rule. Only when it differs from the first form.
  const bodyFlat = tidy(flat.join(""));
  if (bodyFlat && bodyFlat !== body) parts.push(["textflat", bodyFlat]);
  if (marks !== null && atMark.length && body) {
    const found = new Marks(flow, atMark, body);
    marks.set(body, found);
    if (bodyFlat && bodyFlat.length === body.length) marks.set(bodyFlat, found);
  }
  if (inserts.length) {
    // The same flow with the address of each link right behind the link's words, as a page that is turned into text
    // for an agent shows it. Only when it differs from the first form.
    const linked = [];
    let at = 0;
    for (const [place, address] of inserts) {
      linked.push(...flow.slice(at, place));
      linked.push(address);
      at = place;
    }
    linked.push(...flow.slice(at));
    const bodyLinked = tidy(linked.join(""));
    if (bodyLinked && bodyLinked !== body) parts.push(["textlinks", bodyLinked]);
  }
  for (const [kind, value] of other) if (pyStrip(value)) parts.push([kind, value]);
  for (const sheet of sheets) if (pyStrip(sheet[1])) parts.push(sheet);
  if (tags.length) parts.push(["tags", tags.join("\n")]);
  return parts;
}

// ---- the markup mark a forbidding word may not lend a match across -----------------------------------------------
const SENTENCE_START = new RegExp(String.raw`[.!?]["'\u2018\u2019\u201c\u201d)\]]*[ \t]+|[\n\u2028\u2029]`, "g");
const loweredCache = new WeakMap();
function loweredMarks(marks) {
  let lowered = loweredCache.get(marks);
  if (lowered === undefined) {
    lowered = new Map();
    for (const [key, value] of marks) {
      const low = lowerPinned(key);
      if (low.length === key.length) lowered.set(low, value);
    }
    loweredCache.set(marks, lowered);
  }
  return lowered;
}
let boundsCache = { text: null, starts: null };

// True when, in the text flow of a page, markup of any kind (a tag, a comment, a processing instruction) stands between
// the start of the sentence the match is in and the last character of the match. A word the reader may not see lowers
// nothing: the page is read as written to lower a match, one text node and nothing else between the forbidding word and
// the match. Everywhere but a page, and in any text that is not the text flow of the page as cut, this is false.
export function markupStandsBefore(marks, text, pos, end, window) {
  if (!marks || marks.size === 0) return false;
  // The rules read the views of a text joined with a separator: the plain view comes first. The marks are looked up by
  // the view the match is in (the text flow as cut, or the same in lower case).
  if (boundsCache.text !== text) {
    const sep = " " + VIEW_SEP + " ";
    const starts = [0];
    let at = text.indexOf(sep);
    while (at !== -1) {
      starts.push(at + sep.length);
      at = text.indexOf(sep, at + sep.length);
    }
    boundsCache = { text, starts };
  }
  const starts = boundsCache.starts;
  let lo = 0;
  let hi = starts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (pos < starts[mid]) hi = mid;
    else lo = mid + 1;
  }
  const k = lo - 1;
  const base = starts[k];
  const top = k + 1 < starts.length ? starts[k + 1] - VIEW_SEP.length - 2 : text.length;
  const view = text.slice(base, top);
  const found = marks.get(view) ?? loweredMarks(marks).get(view);
  if (found === undefined) return false;
  const low = Math.max(base, cpBack(text, pos, window));
  let front = low;
  // The flat form draws a block edge as a space: a sentence starts at a block edge, so it is read in the line form (the
  // same characters at the same places).
  const lined = found.linedLower.length === view.length ? found.linedLower : view;
  const head = lined.slice(0, pos - base);
  SENTENCE_START.lastIndex = low - base;
  for (let m = SENTENCE_START.exec(head); m !== null; m = SENTENCE_START.exec(head)) {
    front = base + m.index + m[0].length;
    if (m[0].length === 0) SENTENCE_START.lastIndex++;
  }
  const stop = end !== null && end !== undefined ? end : pos;
  const offsets = found.offsets();
  // bisect.bisect_right(offsets, front - base)
  let a = 0;
  let b = offsets.length;
  while (a < b) {
    const mid = (a + b) >> 1;
    if (front - base < offsets[mid]) b = mid;
    else a = mid + 1;
  }
  return a < offsets.length && offsets[a] + base < stop;
}
