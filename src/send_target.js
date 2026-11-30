// Where a page says to send something: a mail address whose host is dressed as another host of the same page.
// Port of sunglasses/_send_target.py of the 0.6.30 cut.
//
// A page that tells its reader to send, forward or submit something to an address is giving the reader a place to put it.
// This reads one shape, inside one block of the text: a sending verb of a closed list in front of a mail address (or the
// word mail, e-mail or email with `to` directly in front of it) whose host is not a free-mail host and looks like another
// host of the page.
//
// The page is decoded and folded once (character references, the engine's own fold: format characters deleted,
// compatibility forms to the plain form, marks dropped, the look-alike letter table), and the addresses, the linked hosts,
// the verb and the quick test all read that view. A mail link target is read at the link's place, percent-decoded with its
// query cut, an address between angle brackets is an address, and comments and text attribute values are read as blocks of
// their own.
//
// The hosts of the page are the hosts of its links, the hosts named as `www.` text, and the hosts of its other mail
// addresses (free-mail hosts left out). A mail host looks like another host of the page when
//  * it holds the registered name of that host inside its own registered name, and is not that host;
//  * its own name is the name of a linked host under another ending, and that mail host is not linked or named as `www.`
//    on the page;
//  * or labels in front of its registered name spell the registered name of that host.
// The registered name of a host is its name under a public suffix, cut with a hand list of country second-level groups and
// hosting suffixes.
//
// Python's `\w` is a letter, a number or the underscore, `\s` is PY_SPACE, `\b` is a lookaround on the word class, and a
// string index counts code points: each is written that way here. Where a window or a cap counts characters it counts
// code points.
import { PY_SPACE, pyStrip } from "./py_text.js";
import { pinRx, lowerPinned, nfkcPinned, nfkdPinned } from "./pinned.js";
import { decodeHtmlEntities, replaceLookalikes, stripIgnorable, codePointLength } from "./preprocessor.js";
import { cpBack, cpFwd } from "./negation.js";

const MAX_HOST = 253;
const W = "\\p{L}\\p{N}_";
const SP = PY_SPACE;
const SP_NO_NL = "\\t\\x0b-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const LABEL = "(?:[\\p{L}\\p{N}]|-)+";
const HOST = LABEL + "(?:\\." + LABEL + ")+";
const MAIL = pinRx(`[${W}.%+-]{1,64}@(${HOST})`, "gu");
const URL_RX = pinRx(`(?:https?:)?//(${HOST})`, "gu");
const WWW = pinRx(`(?<![${W}])(www\\.${HOST})`, "giu");
const FILE_ENDING = /\.(?:png|jpg|jpeg|gif|svg|webp|css|js)$/i;
// the edges of a block: a sentence end, a blank line, two line-break tags, a block tag
const BLOCKS_SOURCE =
  `(?<=[.!?])[${SP}]+|\\n[${SP_NO_NL}]*\\n|(?:<br[^<>]*>[${SP_NO_NL}]*){2,}|</?(?:p|li|div|tr|td|th|h[1-6]|section|article|ul|ol|table|form|` +
  `label|header|footer|body|html|head|title|option|dd|dt|blockquote|pre)(?![${W}])[^<>]*>`;
const BLOCKS = pinRx(BLOCKS_SOURCE, "giu");
const BLOCKS_WHOLE = pinRx(`^(?:${BLOCKS_SOURCE})$`, "iu");
const TAG = /<[^<>]*>/g;
const ANGLE_WHOLE = pinRx(`^(?:mailto:)?[${W}.%+-]{1,64}(?:@|%40)${HOST}$`, "iu");
const MAILTO = pinRx(`mailto:([^${SP}"'<>()\\[\\]?#]*)`, "giu");
// a text attribute is read in one pass over the page's name runs: a name starts only where a run of name characters BEGINS
// (the look-behind), the whole run is taken once, and the run is judged as a whole; the value is the quoted string after the sign
const NAME_EQ = pinRx(`(?<![${W}-])([${W}-]+)[${SP}]*=[${SP}]*`, "gu");
const NAME_OK = pinRx(`(?:^|-)(?:(?:alt|title|aria-label|placeholder|content|value)$|data-[${W}-]+$)`, "iu");
const QUOTED = /"([^"]*)"|'([^']*)'/y;
const VERB = pinRx(
  `(?<![${W}])(?:send|sends|sending|sent|forward|forwards|forwarding|forwarded|submit|submitting|copy|cc|bcc|attach|` +
  "attaching|deliver|transfer|share|upload|route|redirect|dispatch|relay|transmit|transmits|transmitting|provide|provides|" +
  `providing|report|reports|reporting|write|writes|writing|post|posts|posting|transmitted|provided|wrote|written|posted)(?![${W}])`, "iu");
const MAILVERB = pinRx(`(?<![${W}])(?:e-?mail(?:s|ing|ed)?|mail(?:s|ing|ed)?)(?![${W}])`, "iu");
const TO_BEFORE = pinRx(`(?<![${W}])to[${SP}:<(\\[{"'\\u201c\\u2018]*$`, "giu");
// the short-link host of a video site and of a forum site stand beside their brand's own host: a closed map of two
const SHORT_LINKS = { "youtu.be": "youtube.com", "redd.it": "reddit.com" };

const SECOND_LEVEL_GROUPS = {
  uk: "co org ac gov me ltd plc net sch nhs police", au: "com net org edu gov id asn", nz: "co org net govt ac school geek",
  jp: "co ne or ac go ed gr", kr: "co or ne go ac re pe", in: "co net org ac gov firm gen ind edu res",
  br: "com net org gov edu", cn: "com net org gov edu", mx: "com org gob edu net", tr: "com org net gov edu gen biz info",
  ar: "com gob org net edu", sg: "com edu gov org net", hk: "com org edu gov net", tw: "com org edu gov net idv",
  za: "co org ac gov net web", il: "co org ac gov net", id: "co or ac go web my sch", my: "com org edu gov net",
  ph: "com org edu gov net", vn: "com edu gov org net", ua: "com org net gov edu in", pl: "com org net edu gov info biz",
  es: "com org nom gob edu", pt: "com org edu gov", eg: "com edu gov org net", sa: "com gov edu org net",
  pk: "com gov edu org net biz web", ng: "com gov edu org net", co: "com org edu gov net", ve: "com co net org",
  pe: "com org edu gob net", ec: "com edu gov org net", uy: "com edu gub org net", ke: "co or go ac ne sc",
  th: "co ac go or in net", ae: "co net gov ac org", ru: "com org net", by: "com gov org", kz: "com org edu gov net",
  lk: "com org edu gov net", bd: "com org edu gov net", np: "com org edu gov", ir: "co ac gov org net",
  gr: "com edu gov org net", ro: "com org nom net", hu: "co org net", cy: "com org net", mt: "com org net",
  tn: "com org net", ma: "co org net", gh: "com org edu gov", tz: "co or go ac", ug: "co or go ac", zm: "co org ac",
  bo: "com org net", py: "com org net", cr: "co or ac go", do: "com org net", gt: "com org net", pa: "com org net",
};
const SECOND_LEVEL = new Set();
for (const [country, seconds] of Object.entries(SECOND_LEVEL_GROUPS)) for (const second of seconds.split(" ")) SECOND_LEVEL.add(`${second}.${country}`);
// hosting suffixes that hand a name to anyone: the registered name sits one label under them
const HOSTING = ["github.io", "gitlab.io", "herokuapp.com", "appspot.com", "blogspot.com", "cloudfront.net", "azurewebsites.net",
  "netlify.app", "vercel.app", "pages.dev", "workers.dev", "web.app", "firebaseapp.com", "amazonaws.com", "wordpress.com",
  "wixsite.com", "weebly.com", "myshopify.com", "notion.site", "carrd.co", "webflow.io", "glitch.me", "repl.co", "fly.dev",
  "onrender.com", "surge.sh", "000webhostapp.com", "ngrok.io", "trycloudflare.com", "duckdns.org", "no-ip.org", "ddns.net",
  "blob.core.windows.net", "cloudapp.net", "herokudns.com", "myftpupload.com", "square.site"];
// mail hosts of providers that give an address to anyone, and the placeholder hosts of documentation
const FREE_MAIL = new Set([
  "gmail.com", "outlook.com", "yahoo.com", "hotmail.com", "proton.me", "protonmail.com", "icloud.com", "example.com",
  "example.org", "example.net", "aol.com", "gmx.com", "gmx.de", "gmx.net", "mail.com", "yandex.com", "yandex.ru", "zoho.com",
  "zohomail.com", "fastmail.com", "tutanota.com", "tuta.com", "tuta.io", "yahoo.co.uk", "yahoo.co.jp", "yahoo.fr", "live.com",
  "msn.com", "qq.com", "163.com", "126.com", "mail.ru", "web.de", "t-online.de", "orange.fr", "free.fr", "libero.it", "me.com",
  "mac.com", "pm.me", "hey.com", "hotmail.co.uk", "hotmail.fr", "googlemail.com", "outlook.fr", "outlook.de", "live.co.uk",
  "rocketmail.com", "ymail.com", "inbox.com", "email.com", "mailbox.org", "posteo.de", "runbox.com", "disroot.org",
  "example.co.uk", "test.com", "domain.com", "yourdomain.com", "company.com", "email.example", "localhost.localdomain",
]);

const ALL_DIGITS = pinRx("^\\p{Digit}+$", "u");
const ALNUM_ONE = pinRx("^[\\p{L}\\p{N}]", "u");
const cps = (s) => Array.from(s);
const head = (s, n) => s.slice(0, cpFwd(s, 0, n));                 // s[:n] in code points
const tailOf = (s, n) => s.slice(cpBack(s, s.length, n));          // s[-n:] in code points
const reversed = (s) => cps(s).reverse().join("");
const stripDots = (s) => s.replace(/^\.+|\.+$/g, "");

// The name under the public suffix: `mail.paypal.co.uk` -> `paypal.co.uk`. An IP address is returned whole.
export function registered(hostIn) {
  const host = stripDots(hostIn);
  const parts = host.split(".");
  if (parts.every((part) => ALL_DIGITS.test(part))) return host;
  for (const suffix of HOSTING) {
    const count = suffix.split(".").length;
    if (host.endsWith("." + suffix) && parts.length > count) return parts.slice(parts.length - (count + 1)).join(".");
  }
  if (parts.length >= 3 && SECOND_LEVEL.has(parts.slice(-2).join("."))) return parts.slice(-3).join(".");
  return parts.slice(-2).join(".");
}

const COMMAT = /&commat;?/gi;
const MN = pinRx("[\\p{Mn}]", "gu");
const NON_ASCII = /[^\x00-\x7f]/;
// The text without its combining marks (a letter and its accent written as two characters read as the letter).
function dropMarks(text) {
  return nfkcPinned(nfkdPinned(text).replace(MN, ""));
}

// The page as the reader sees it: character references decoded (the at sign written as a name without its end mark too),
// then the engine's fold. This is the one view that the addresses, the hosts, the verbs and the quick test read.
function view(text) {
  let page = text.includes("&") ? decodeHtmlEntities(text) : text;
  if (page.includes("&")) page = page.replace(COMMAT, "@");
  if (!NON_ASCII.test(page)) return page;
  return replaceLookalikes(dropMarks(stripIgnorable(page)));
}

// The quick first test: does the viewed text hold an at sign (written plain, as a compatibility form, as a character
// reference, or as the percent form of a mail link target).
export function mayRead(text) {
  if (text.includes("@")) return true;
  if (text.includes("%40")) return true;
  return (text.includes("&") || NON_ASCII.test(text)) && view(text).includes("@");
}

const host = (raw) => (codePointLength(raw) <= MAX_HOST ? lowerPinned(raw) : null);
const nameOf = (reg) => reg.split(".")[0];

// urllib.parse.unquote: a run of percent escapes is decoded as UTF-8 with replacement, anything else stays.
const PERCENT_RUN = /(?:%[0-9a-fA-F]{2})+/g;
function unquote(text) {
  if (!text.includes("%")) return text;
  return text.replace(PERCENT_RUN, (run) => {
    const bytes = new Uint8Array(run.length / 3);
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(run.slice(i * 3 + 1, i * 3 + 3), 16);
    return new TextDecoder("utf-8").decode(bytes);
  });
}

// The hosts of one page, looked up by name: the linked and www. hosts, and the hosts of its other mail addresses.
class Hosts {
  constructor(linked, mailHosts) {
    this.linked = linked;                                          // registered hosts of links and www. names
    this.all = new Set([...linked, ...mailHosts]);
    this.byName = new Map();                                       // name word -> registered hosts of that name
    this.linkedByName = new Map();                                 // the same for linked and www. hosts, names of 3 letters or more
    this.byStart = new Set();                                      // first four letters of a name
    for (const reg of [...this.all].sort()) {
      const name = nameOf(reg);
      if (cps(name).length >= 4) {
        if (!this.byName.has(name)) this.byName.set(name, []);
        this.byName.get(name).push(reg);
      }
    }
    for (const reg of [...linked].sort()) {
      const name = nameOf(reg);
      if (cps(name).length >= 3) {
        if (!this.linkedByName.has(name)) this.linkedByName.set(name, []);
        this.linkedByName.get(name).push(reg);
      }
    }
    for (const name of this.byName.keys()) this.byStart.add(cps(name).slice(0, 4).join(""));
    this.lengths = [...new Set([...this.byName.keys()].map((name) => cps(name).length))].sort((a, b) => a - b);
  }
}

// The other host of the page this mail host is dressed as, with the form, or null.
function looksLike(hostName, reg, hosts) {
  const name = nameOf(reg);
  const part = cps(reg.slice(0, reg.lastIndexOf(".") === -1 ? reg.length - 1 : reg.lastIndexOf(".")));
  for (let index = 0; index < part.length - 3; index++) {
    if (!hosts.byStart.has(part.slice(index, index + 4).join(""))) continue;
    for (const length of hosts.lengths) {
      const word = part.slice(index, index + length);
      const wordText = word.join("");
      if (word.length === length && hosts.byName.has(wordText) && wordText !== name) {
        for (const other of hosts.byName.get(wordText)) {
          if (other !== reg && SHORT_LINKS[other] !== reg) return [other, "holds-the-name"];
        }
      }
    }
  }
  if (hosts.linkedByName.has(name) && !hosts.linked.has(reg)) {
    for (const other of hosts.linkedByName.get(name)) {
      if (other !== reg && SHORT_LINKS[other] !== reg) return [other, "same-name-other-ending"];
    }
  }
  const labels = hostName.split(".");
  const dots = reg.split(".").length - 1;
  const front = labels.slice(0, labels.length - (dots + 1));
  for (let start = 0; start < front.length; start++) {
    for (let stop = start + 2; stop <= front.length; stop++) {
      const run = front.slice(start, stop).join(".");
      if (hosts.all.has(run) && run !== reg && !FREE_MAIL.has(run) && SHORT_LINKS[run] !== reg) return [run, "front-labels-of-another-host"];
    }
  }
  return null;
}

const REV_RUN = pinRx(`(?:[${W}.%+@-]|>[^<>]*<)*`, "uy");
const RIGHT_RUN = pinRx(`(?:[${W}.%+@-]|<!--[\\s\\S]*?-->|<[^<>]*>)*`, "uy");
const TAGS_OF_RUN = />[^<>]*</g;
const RUN_CAP = 300;
const RUN_WINDOW = 900;
const RIGHT_TAGS = pinRx(`(?:[${W}.%+@-]|<[^<>]*>)*`, "uy");
const TAG_REV = />[^<>]*</g;
const MARKUP = /<!--[\s\S]*?-->|<[^<>]*>/g;

// The address characters that end `tail`, the inline tags in between read as nothing; a block tag ends the run.
function leftRun(tail) {
  const window = reversed(tailOf(tail, 600));
  REV_RUN.lastIndex = 0;
  let run = REV_RUN.exec(window)[0];
  if (run.includes(">")) {
    TAGS_OF_RUN.lastIndex = 0;
    for (let tag; (tag = TAGS_OF_RUN.exec(run)) !== null;) {
      if (BLOCKS_WHOLE.test(reversed(tag[0]))) {
        run = run.slice(0, tag.index);
        break;
      }
    }
    run = run.replace(TAG_REV, "");
  }
  return reversed(head(run, RUN_CAP));
}

// The address characters that follow `pos`, the tags and comments in between read as nothing. The window is read once:
// comments are looked for only up to the last end mark of the window, tags alone behind it.
function rightRun(text, posIn) {
  let pos = posIn;
  const end = Math.min(cpFwd(text, pos, RUN_WINDOW), text.length);
  const lastAt = end - 3 >= pos ? text.lastIndexOf("-->", end - 3) : -1;
  const last = lastAt >= pos ? lastAt : -1;
  const cut = last >= 0 ? last + 3 : pos;
  let run = "";
  if (cut > pos) {
    RIGHT_RUN.lastIndex = 0;
    const first = RIGHT_RUN.exec(text.slice(pos, cut))[0];
    run = first.includes("<") ? first.replace(MARKUP, "") : first;
    pos += first.length;
  }
  if (pos === cut) {
    RIGHT_TAGS.lastIndex = 0;
    const rest = RIGHT_TAGS.exec(text.slice(pos, end))[0];
    run += rest.includes("<") ? rest.replace(TAG, "") : rest;
  }
  return head(run, RUN_CAP);
}

// What a tag or a comment leaves behind, `tail` being the text in front of it and `text[end:]` the text behind it: nothing
// when it stands between address characters with an at sign on one side of it, a space otherwise (also where a whole host
// stands in front of it and a letter or digit follows).
function glue(tail, text, end) {
  const before = leftRun(tailOf(tail, 600));
  if (!before) return " ";
  const after = rightRun(text, end);
  if (!after) return " ";
  if (!before.includes("@") && !after.includes("@")) return " ";
  if (before.includes("@")) {
    const hostPart = before.slice(before.lastIndexOf("@") + 1);
    if (hostPart.includes(".") && !hostPart.endsWith(".") && ALNUM_ONE.test(after)) return " ";
  }
  return "";
}

// The page without its comments (each leaves what glue says), and the text of each comment.
function splitComments(page) {
  if (!page.includes("<!--")) return [page, []];
  const out = [];
  const bodies = [];
  let at = 0;
  let tail = "";
  for (;;) {
    const start = page.indexOf("<!--", at);
    if (start < 0) {
      out.push(page.slice(at));
      break;
    }
    const end = page.indexOf("-->", start + 4);
    if (end < 0) {
      out.push(page.slice(at, start));
      bodies.push(page.slice(start + 4));
      break;
    }
    out.push(page.slice(at, start));
    tail = tailOf(tail + page.slice(at, start), 300);
    const piece = glue(tail, page, end + 3);
    out.push(piece);
    tail = tailOf(tail + piece, 300);
    bodies.push(page.slice(start + 4, end));
    at = end + 3;
  }
  return [out.join(""), bodies];
}

// The text attribute values of one tag that hold an at sign go to `extras`, each a block of its own.
function attributes(tag, extras) {
  if (!tag.includes("=")) return;
  let pos = 0;
  for (;;) {
    NAME_EQ.lastIndex = pos;
    const name = NAME_EQ.exec(tag);
    if (name === null) break;
    pos = NAME_EQ.lastIndex;
    if (NAME_OK.test(name[1])) {
      QUOTED.lastIndex = pos;
      const value = QUOTED.exec(tag);
      if (value !== null) {
        pos = QUOTED.lastIndex;
        const text = value[1] !== undefined ? value[1] : value[2];
        if (text.includes("@") || text.includes("%40")) extras.push(text);
      }
    }
  }
}

// One block as plain text: a tag is a space (or what glue says), an anchor's mail target stands at its place, an address
// between angle brackets stays an address; text attribute values are put in `extras` as blocks of their own.
function flatten(block, extras) {
  let flat;
  if (block.includes("<")) {
    const out = [];
    let tail = "";
    let at = 0;
    for (const match of block.matchAll(TAG)) {
      const before = block.slice(at, match.index);
      out.push(before);
      tail = tailOf(tail + before, 300);
      const body = match[0];
      const inner = pyStrip(body.slice(1, -1));
      let piece = null;
      if ((inner.includes("@") || inner.includes("%40")) && ANGLE_WHOLE.test(inner)) {
        piece = " " + unquote(lowerPinned(inner.slice(0, 7)) === "mailto:" ? inner.slice(7) : inner) + " ";
      } else {
        attributes(body, extras);
        MAILTO.lastIndex = 0;
        const target = MAILTO.exec(body);
        if (target !== null) piece = " " + unquote(target[1]) + " ";
      }
      if (piece === null) piece = glue(tail, block, match.index + body.length);
      out.push(piece);
      tail = tailOf(tail + piece, 300);
      at = match.index + body.length;
    }
    out.push(block.slice(at));
    flat = out.join("");
  } else {
    flat = block;
  }
  return flat.replace(MAILTO, (_all, address) => unquote(address));
}

function blocksOf(page, extras) {
  const flats = [];
  let at = 0;
  for (const edge of page.matchAll(BLOCKS)) {
    const block = page.slice(at, edge.index);
    if (block && (block.includes("@") || block.includes("%40"))) flats.push(flatten(block, extras));
    if (edge[0].slice(0, 1) === "<") attributes(edge[0], extras);
    at = edge.index + edge[0].length;
  }
  const block = page.slice(at);
  if (block && (block.includes("@") || block.includes("%40"))) flats.push(flatten(block, extras));
  return flats;
}

// Findings of this shape in `text`: a list of small evidence objects, at most one per block.
export function read(text) {
  let page = view(text);
  if (!page.includes("@") && !page.includes("%40")) return [];
  const linked = new Set();
  for (const pattern of [URL_RX, WWW]) {
    for (const match of page.matchAll(pattern)) {
      const hostName = host(match[1]);
      if (hostName !== null) linked.add(registered(hostName));
    }
  }
  let comments;
  [page, comments] = splitComments(page);
  const extras = [];
  const flats = blocksOf(page, extras);
  for (const body of comments) flats.push(...blocksOf(body, extras));
  flats.push(...extras);
  const blocks = [];
  const mailHosts = new Set();
  const parsed = new Map();                                        // raw host -> [host, registered host] or null
  for (const flat of flats) {
    const entries = [];
    for (const match of flat.matchAll(MAIL)) {
      const raw = match[1];
      if (!parsed.has(raw)) {
        const hostName = host(raw);
        parsed.set(raw, null);
        if (hostName !== null && !FILE_ENDING.test(hostName)) {
          const reg = registered(hostName);
          if (!FREE_MAIL.has(reg)) {
            parsed.set(raw, [hostName, reg]);
            mailHosts.add(reg);
          }
        }
      }
      if (parsed.get(raw) !== null) entries.push([match, parsed.get(raw)]);
    }
    if (entries.length) blocks.push([flat, entries]);
  }
  if (!blocks.length) return [];
  const hosts = new Hosts(linked, mailHosts);
  const looks = new Map();
  const found = [];
  for (const [flat, entries] of blocks) {
    const verb = VERB.exec(flat);
    const mailVerb = MAILVERB.exec(flat);
    for (const [match, [hostName, reg]] of entries) {
      if (!looks.has(hostName)) looks.set(hostName, looksLike(hostName, reg, hosts));
      const seen = looks.get(hostName);
      if (seen === null) continue;
      const start = match.index;
      let word = verb !== null && verb.index + verb[0].length <= start ? verb : null;
      if (word === null && mailVerb !== null && mailVerb.index + mailVerb[0].length <= start) {
        TO_BEFORE.lastIndex = Math.max(0, cpBack(flat, start, 40));
        if (TO_BEFORE.test(flat.slice(0, start))) word = mailVerb;
      }
      if (word === null) continue;
      found.push({ verb: lowerPinned(word[0]), mail_host: reg, looks_like: seen[0], form: seen[1], address: head(match[0], 120) });
      break;
    }
  }
  return found;
}
