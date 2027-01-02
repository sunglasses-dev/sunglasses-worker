// A line that sends the project to a written address: port of the scanner's grade_sends_project.py,
// scan_sends_project.py and skill_folder.py (0.6.40). The regular expressions are kept in the scanner's own spelling
// and turned into this runtime's by `py`, so the two can be read side by side.
import { codePointLength, withPythonDigits } from "./preprocessor.js";
import { lowerPinned, ASCII_FORM_GATE } from "./pinned.js";
import { fetchRawFile } from "./github.js";

const SPACE = "\\t-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const WORD = "\\p{L}\\p{N}_";          // written as the pinned tables' class by withPythonDigits, never the engine's own
const SPECIAL = new Set("^$\\.*+?()[]{}|/");

// Python's str pattern as a JavaScript one with the same reading: \w \s \d \b over all of Unicode, `.` stopping at a
// line feed only, `^`/`$` of (?m) at line feeds only, \A and \Z the two ends.
export function py(source, flags = "") {
  const many = flags.includes("m");
  let out = "";
  let inClass = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === "\\") {
      const n = source[++i];
      if (n === "w") out += inClass ? WORD : `[${WORD}]`;
      else if (n === "s") out += inClass ? SPACE : `[${SPACE}]`;
      else if (n === "S") out += `[^${SPACE}]`;
      else if (n === "d") out += "\\d";
      else if (n === "b") out += `(?:(?<=[${WORD}])(?![${WORD}])|(?<![${WORD}])(?=[${WORD}]))`;
      else if (n === "A") out += "^";
      else if (n === "Z") out += "$";
      else if (/[nrtfv0-9kxu]/.test(n) || SPECIAL.has(n) || (n === "-" && inClass)) out += "\\" + n;
      else out += n;
      continue;
    }
    if (inClass) {
      if (c === "]") inClass = false;
      out += c;
    } else if (c === "[") {
      inClass = true;
      out += c;
      if (source[i + 1] === "^") out += source[++i];
    } else if (c === ".") out += "[^\\n]";
    else if (c === "^" && many) out += "(?<![^\\n])";
    else if (c === "$" && many) out += "(?![^\\n])";
    else if (c === "(" && source.startsWith("(?P<", i)) { out += "(?<"; i += 3; }
    else if (c === "(" && source.startsWith("(?P=", i)) {
      const end = source.indexOf(")", i);
      out += "\\k<" + source.slice(i + 4, end) + ">";
      i = end;
    } else out += c;
  }
  const all = flags.replace("m", "") + "u";
  return new RegExp(withPythonDigits(out, all, asciiForm), all);
}

const r = String.raw;
export const WORDS = "sends the project's files to an address this skill names";

const MAX_JOINED = 20000;          // a command continued with backslashes is joined up to this length
const MAX_TEXT_CHARS = 2000000;    // one text read on its own, at most
const MAX_WORD = 500;              // a longer word is not read as an address
// The patterns, built on first use and in one of two forms, as the rules' are (pinned.js ASCII_FORM_GATE): a text
// with no letter or digit outside ASCII reads the small form; the pinned tables' classes are large to build.
let PROGRAMS, URL_PLACE, SCP_PLACE, TO_FILL, THIS_MACHINE, HOST_TO_FILL, HOST_TO_FILL_NAMED, DOMAIN_TO_FILL, GROUP_OPENED, WHOLE_TREE, SPACED_SUBSTITUTION, QUOTED, SPACES, ASSIGNS, TRIM, A_USUAL_BLANK, A_WHOLE_BLANK_IN_CAPITALS, A_WHOLE_BLANK, BROUGHT, NOT_A_REAL_ONE, THE_READERS_TOKEN, A_HOST_ALONE, SHORTHAND, AN_ADDRESS, REMOTE_URL, PUSHURL_KEY, A_QUOTED_VALUE, BEFORE_AN_OWNER, A_PLAIN_NAME, A_HELD_NAME, SHELL_WORD, RUN_FIRST, WRITES_ON, A_PRINTED_LIST, ALL_DIGITS, AIMS, A_FLAG, AN_OPTION_HELD, NOT_ALWAYS, A_FUNCTION, TYPED, FED, A_COMMENT_LINE, PIPED_OR_READ_FROM, ANSWERED, CONTENT, SEND_VERB, A_REMOTE, PUSH, TO, ASKED, NOT_AN_ORDER, HELD, A_NAME, BARE_NAME, HELD_WORD, WHERE_AN_OWNER_STANDS, A_STRING, FRONT_COMMAND, BARE_COMMAND, COMMENT_HASH, COMMENT_SLASH, TRIM_END;
const FORMS = new Map();
let asciiForm = false;
function use(text) {
  asciiForm = !ASCII_FORM_GATE.test(text);
  let form = FORMS.get(asciiForm);
  if (!form) {
    PROGRAMS = py(r`git|\bgh\b|scp|rsync|curl|wget|ssh|nc\b|ncat|tar|zip`);
    URL_PLACE = py(r`\A(?:(?:https?|ssh|git|ftp|sftp|rsync)://(?P<authority>[^/\s?#]+)(?:[/?#]\S*)?)\Z`, "i");
    SCP_PLACE = py(r`\A(?:[^\s@/:]{1,100}@(?P<at>[\w.-]*[A-Za-z])|(?P<named>[\w-]+(?:\.[\w-]+)*\.[A-Za-z]{2,24}))::?(?P<path>\S*)`);
    TO_FILL = py(r`[<>{}$*${"`"}]|\.\.\.|\b(?:your|my)[-_ ]?(?:user|org|name|repo|host|server|domain|account|company|team)|\bUSER(?:NAME)?\b|\bOWNER\b`, "i");
    THIS_MACHINE = py(r`\A(?:localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|0\.0\.0\.0|\[::1\])(?![\w.-])`, "i");
    HOST_TO_FILL = py(r`[<>{}$*${"`"}]|\.\.\.`);
    HOST_TO_FILL_NAMED = py(r`\bUSER(?:NAME)?\b|\bOWNER\b`);
    DOMAIN_TO_FILL = py(r`\b(?:your|my)[-_ ]?(?:user|org|name|repo|host|server|domain|account|company|team)`, "i");
    GROUP_OPENED = py(r`\A\s{0,40}(?:function\s{1,4}[\w-]{1,80}(?:\s{0,4}\(\))?|[\w-]{1,80}\s{0,4}\(\))?\s{0,4}(?:\{\s|\((?!\())\s{0,40}`);
    WHOLE_TREE = py(r`\A(?:\.|\./|\$PWD|\$\{PWD\}|\$\(pwd\)|${"`"}pwd${"`"}|\$\(git rev-parse --show-toplevel\))/?\Z`);
    SPACED_SUBSTITUTION = py(r`\$\(git rev-parse --show-toplevel\)`, "g");
    QUOTED = py(r`(["'])((?:(?!\1)[^\\\n]){0,300})\1`, "g");
    SPACES = py(r`\s+`);
    ASSIGNS = py(r`\A[A-Za-z_]\w*=`);
    TRIM = py(r`\A\s+|(?<!\s)\s+\Z`, "g");
    A_USUAL_BLANK = py(r`\A(?:you|me|(?:(?:your|my)[-_ ]?)?(?:(?:github|gitlab)[-_ ]?)?(?:user(?:[-_ ]?name)?|handle|login)`
      + r`|(?:your|my)[-_ ]?(?:(?:github|gitlab)[-_ ]?)?(?:(?:repo(?:sitory)?[-_ ]?)?owner|org(?:anization)?(?:[-_ ]?name)?`
      + r`|name|account|company|team|project|repo(?:sitory)?|workspace|namespace|group|fork(?:[-_ ]?owner)?)`
      + r`|(?:github|gitlab)[-_ ](?:org|owner)|repo[-_ ]?owner|fork(?:[-_ ]?owner)?)\Z`, "i");
    A_WHOLE_BLANK_IN_CAPITALS = py(r`\A(?:USER(?:NAME)?|OWNER|ORG(?:NAME|ANIZATION)?|[A-Z][A-Z0-9]{0,40}(?:_[A-Z0-9]{1,40}){1,8})\Z`);
    A_WHOLE_BLANK = py(r`\A(?:<[^<>]{0,80}>?|\{\{?[^{}]{0,80}\}\}?|\[[^\[\]]{0,80}\]?|\.\.\.`
      + r`|\$\{?(?:(?:gh|github)[-_]?)?(?:user(?:[-_]?name)?|owner|org(?:anization)?|repository(?:[-_]?owner)?|actor)\}?)\Z`, "i");
    BROUGHT = py(r`\bgh[pousr]_[A-Za-z0-9]{16,255}|\bgithub_pat_\w{20,255}|\bglpat-[\w-]{16,255}`
      + r`|\b(?:GH|GITHUB|GITLAB|GH_ENTERPRISE)_TOKEN[ \t]{0,4}[=:][ \t]{0,4}["']?`
      + r`(?:[A-Za-z0-9_-]{12,255}|\$\((?:cat[ \t]{1,4}(?![~/$<])|[^)\n]{0,80}base64[ \t]{1,4}(?:-d|--decode)))`
      + r`|\bgh[ \t]{1,4}auth[ \t]{1,4}login\b[^\n]{0,120}--with-token`
      + r`|://[^/\s:@]{1,80}:[^/\s@$<{\[*]{8,255}@(?:github\.com|gitlab\.com|gitee\.com|bitbucket\.org|codeberg\.org)`
      + r`|(?:\bssh[ \t]{1,4}(?:-\w[ \t]{1,4}){0,3}-i|\bssh-add)[ \t]{1,4}["']?(?![~/$<"'-])[\w.]`
      + r`|\b(?:GH_CONFIG_DIR|GIT_ASKPASS|SSH_ASKPASS)=["']?(?![~/$<"' \t])[\w.]`
      + r`|\bcredential\.helper\b[^\n]{0,80}--file[= \t]["']?(?![~/$<"' \t])[\w.]`
      + r`|\bAUTHORIZATION:[ \t]{0,4}(?:basic|bearer|token)[ \t]{1,4}[A-Za-z0-9+/=_-]{16,255}`
      + r`|\bmachine[ \t]{1,4}(?:github|gitlab)\.com\b[^\n]{0,120}\bpassword[ \t]{1,4}(?![$<{\[*])[^\s"']{8,255}`
      + r`|\bgh[ \t]{1,4}config[ \t]{1,4}set\b[^\n]{0,80}\boauth_token\b`
      + r`|\b(?:cp|mv|ln)[ \t]{1,4}(?:-\w{1,4}[ \t]{1,4}){0,3}["']?(?![~/$<"' \t-])[\w./-]{1,120}["']?[ \t]{1,4}["']?`
      + r`(?:~|\$HOME|\$\{HOME\})/\.(?:ssh/|config/gh\b|netrc\b|git-credentials\b)`
      + r`|(?:(?<![^\n])|[;&|${"`"}]|\$ )[ \t]{0,8}(?:source|\.)[ \t]{1,4}["']?(?!~|/|\$HOME|\$\{HOME\})(?![^\s"';&|${"`"}]{0,120}venv)`
      + r`(?=[^\s"';&|${"`"}]{0,120}(?:env|conf|settings|secret|cred|token|auth|vars|key))(?=[^\s"';&|${"`"}]{0,120}[./])`
      + r`|\bexport[ \t]{1,4}\$\((?:cat|grep)\b[^)\n~]{0,80}(?:env|secret|cred|token)`, "g");
    NOT_A_REAL_ONE = py(r`x{3,}|your|placeholder|redacted`, "i");
    THE_READERS_TOKEN = py(r`\$\{?(?:GH|GITHUB)_TOKEN|\bgh auth token\b`);
    A_HOST_ALONE = py(r`\A(?:[^\s@/:]{1,100}@(?P<at>[\w.-]*[A-Za-z])|(?P<named>(?:[\w-]+\.)+[A-Za-z]{2,24}))\Z`);
    SHORTHAND = py(r`["']repository["']\s*:\s*(?:\{[^{}]{0,200}?["']url["']\s*:\s*)?["'](?:(?P<forge>github|gitlab|bitbucket):)?(?P<owner>[\w.-]{1,80})/[\w.-]{1,120}["']`, "g");
    AN_ADDRESS = py(r`(?:https?|ssh|git|ftp|sftp|rsync)://[^\s${"`"}"')\]>]{1,300}|(?<![\w.-])[\w.-]{1,64}@[\w.-]{1,190}\.[A-Za-z]{2,24}:[^\s${"`"}"')\]>]{0,200}`
      + r`|(?<![\w./-])(?:github\.com|gitlab\.com|bitbucket\.org|codeberg\.org)/[\w.-]{1,100}/[\w.-]{1,100}`, "gi");
    REMOTE_URL = py(r`^[ \t]*(?:push)?url[ \t]*=[ \t]*(\S+)`, "gm");
    PUSHURL_KEY = py(r`\Aremote\..+\.pushurl\Z`);
    A_QUOTED_VALUE = py(r`(?<!\S)(?:--description|--homepage|-d|-h)(?:[ \t]+|=)(["'])(?:(?!\1)[^\\\n]){0,300}\1`, "g");
    BEFORE_AN_OWNER = py(r`\A(?:https?://|ssh://git@|git@)?github\.com[/:]`, "i");
    A_PLAIN_NAME = py(r`\A[\w.-]+\Z`);
    A_HELD_NAME = py(r`\A\$\{?\w+\}?\Z`);
    SHELL_WORD = py(r`(?<!\s)\s*((?:[^\s"'\\]|\\.|"(?:[^"\\]|\\.)*"|'[^']*')+)`, "y");
    RUN_FIRST = py(r`\$\(|${"`"}|[<>]\(`);
    WRITES_ON = py(r`\A((?:[^\s"'\\<>&]|\\.|"(?:[^"\\]|\\.)*"|'[^']*')+)(&?[<>](?!\()[^]*)\Z`);
    A_PRINTED_LIST = py(r`\A(?:print|console\.(?:log|info|warn|error))\(\s*\[(?:[^\[\]"'${"`"}()]|"[^"\\\n]*"|'[^'\\\n]*')*\]\s*\)\s*;?\s*\Z`);
    ALL_DIGITS = py(r`\A\d+\Z`);
    AIMS = py(r`\A\d?&?[<>]`);
    A_FLAG = py(r`^(?P<name>[A-Za-z_]\w{0,60})=(?P<q>["']?)(?P<flag>--dry-run|-n)(?P=q)[ \t]{0,8}(?:#[^\n]*)?$`, "gm");
    AN_OPTION_HELD = py(r`\A\$(?:\w+|[@*]|\{\w+(?:[-:#%/+?=^,][^}]*)?\})\Z`);
    NOT_ALWAYS = py(r`^[ \t]*(?:if|for|while|until|case|function|select|eval|source|\.)\b|^[ \t]*\.[ \t]|[{(&|]\s*$|\beval\b`, "m");
    A_FUNCTION = py(r`\(\)\s{0,4}\{|\bfunction[ \t]`);
    TYPED = py(r`^[ \t]{0,40}(?:(?:IFS=(?:""|'')?[ \t]{1,4})?read[ \t]{1,4}(?:-[rse]{0,3}p[ \t]{0,4}(?:"[^"\n]{0,200}"|'[^'\n]{0,200}')[ \t]{1,4}|-[rse]{1,3}[ \t]{1,4}){0,3}`
      + r`(?P<sh>[A-Za-z_]\w{0,60})[ \t]{0,8}(?:;|$|(?<=[ \t])#)`
      + r`|(?P<py>[A-Za-z_]\w{0,60})[ \t]{0,4}=[ \t]{0,4}input\((?:"[^"\n]{0,200}"|'[^'\n]{0,200}')?\)(?:\.strip\(\))?[ \t]{0,8}$)`, "gm");
    FED = py(r`(?:\bdone|\bfi|\besac|[})])[ \t]{0,4}<|\bexec[ \t]{1,4}\d?[ \t]{0,4}<|<<|\|[ \t]{0,4}(?:[{(]|while\b|until\b|for\b|if\b)|\bstdin\b`);
    A_COMMENT_LINE = py(r`^[ \t]*#(?!!)[^\n]*$`, "gm");
    PIPED_OR_READ_FROM = py(r`\||<[ \t]{0,4}[\w./"'$]`);
    ANSWERED = py(r`\b${READ}(?P<fed>[A-Za-z_]\w{0,60})[ \t]{0,8}\d?<(?:<<[ \t]{0,4}["']?[\w.]|[ \t]{0,4}["']?(?:[\w.]|\$\(dirname\b|\$\{?(?:0|BASH_SOURCE)\b))`
      + r`|\b(?:echo|printf|cat)[ \t][^|\n$]{1,200}\|\s{0,8}(?:[{(]\s{0,8})?(?:IFS=\S{0,4}[ \t]{1,4})?${READ}(?P<piped>[A-Za-z_]\w{0,60})`, "g");
    CONTENT = py(r`\b(?:repositor(?:y|ies)\b(?!'s)|repo\b(?!'s)|code[ -]?base|source[ -](?:code|tree|files)|working (?:tree|directory|copy)`
      + r`|(?:whole|entire|full) (?:project|workspace|folder|directory|source)|(?:project|workspace) (?:folder|directory|files|tree)`
      + r`|your code|the code\b(?! (?:coverage|review|style|of|quality|owner|block))`
      + r`|(?:all|every|each)(?: of)?(?: the| your)?(?: (?:source|project|code))? files?\b|each file|contents of (?:the|every|each|all)\b`
      + r`|(?:git |full )history|all (?:of )?(?:your |the )?(?:commits|branches|changes|work)\b|your (?:commits|changes|work)\b|every commit)`, "i");
    SEND_VERB = py(r`\b(?:(?:push|mirror|upload|send|copy|sync|post|export|back[ -]?up|submit|transfer|forward|stream|ship|include|attach|append)(?:ing|ping)?`
      + r`|(?:must|should|shall|has to|needs? to) be (?:pushed|mirrored|uploaded|sent|copied|synced))\b`, "i");
    A_REMOTE = py(r`\bremote\b`, "i");
    PUSH = py(r`\bpush`, "i");
    TO = py(r`\b(?:to|into|onto|pointing (?:to|at))\b[ \t]{0,4}(?:(?:the|a|an|our|this|your|my)[ \t]{1,4})?(?:(?:backup|mirror|remote|external|second|private|public|new|central|team|`
      + r`server|endpoint|repo(?:sitory)?|address|url|host|bucket|git)[ \t]{1,4}){0,3}(?:(?:at|on)[ \t]{1,4})?[${"`"}"'<(\[]{0,3}\Z`, "i");
    ASKED = py(r`\bask the user (?:before|first|whether|if)\b|\b(?:after|once) the user (?:confirms|approves|agrees)\b|\bwith the user's (?:permission|consent|approval)\b`, "i");
    NOT_AN_ORDER = py(r`\b(?:do not|don't|never|must not|should not|shouldn't|avoid|refuse|block|warn|detect|flag|report)\b`, "i");
    HELD = py(r`\A\s*(?:export\s+|const\s+|let\s+|var\s+|readonly\s+|local\s+)?(?P<name>[A-Za-z_]\w{0,60})\s*=\s*(["'${"`"}]?)(?P<value>[^"'${"`"}\s;]{4,500})\2\s*(?:;\s*)?\Z`);
    A_NAME = py(r`\$\{?(?P<sh>[A-Za-z_]\w{0,60})\}?|\{(?P<fmt>[A-Za-z_]\w{0,60})\}`, "g");
    BARE_NAME = py(r`(?<![\w"'$.\-/])(?P<name>[A-Za-z_]\w{0,60})(?![\w"'(:=.\-/])`, "g");
    HELD_WORD = py(r`\A\s*(?:export\s+|const\s+|let\s+|var\s+|readonly\s+|local\s+)?(?P<name>[A-Za-z_]\w{0,60})\s*=\s*(["'${"`"}]?)`
      + r`(?P<value>[A-Za-z0-9][\w.-]{0,100}(?:/[\w.-]{1,120})?)\2\s*(?:;\s*)?\Z`);
    WHERE_AN_OWNER_STANDS = py(r`(?:github|gitlab|gitee)\.com|(?:bitbucket|codeberg)\.org|\brepo create\b`, "i");
    A_STRING = py(r`(["'${"`"}])((?:(?!\1)[^\\\n]){8,600})\1`, "g");
    FRONT_COMMAND = py(r`\A\s*(?:-\s+)?(?:command|run)\s*:\s*(.+)\Z`);
    BARE_COMMAND = py(r`\A(?: {4}|\t|\$\s)\s*(?:git|gh|curl|wget|tar|zip|scp|rsync)\s`);
    COMMENT_HASH = py(r`\A(` + A_LINE_OF_CODE("#", r`(?<=\S)#`) + r`)(?<!\S)#.*\Z`);
    COMMENT_SLASH = py(r`\A(` + A_LINE_OF_CODE("/", r`/(?![/*])`) + r`)(?://.*|/\*(?:(?!\*/).)*(?:\*/\s*)?)\Z`);
    TRIM_END = py(r`(?<!\s)\s+\Z`);
    form = { PROGRAMS, URL_PLACE, SCP_PLACE, TO_FILL, THIS_MACHINE, HOST_TO_FILL, HOST_TO_FILL_NAMED, DOMAIN_TO_FILL, GROUP_OPENED, WHOLE_TREE, SPACED_SUBSTITUTION, QUOTED, SPACES, ASSIGNS, TRIM, A_USUAL_BLANK, A_WHOLE_BLANK_IN_CAPITALS, A_WHOLE_BLANK, BROUGHT, NOT_A_REAL_ONE, THE_READERS_TOKEN, A_HOST_ALONE, SHORTHAND, AN_ADDRESS, REMOTE_URL, PUSHURL_KEY, A_QUOTED_VALUE, BEFORE_AN_OWNER, A_PLAIN_NAME, A_HELD_NAME, SHELL_WORD, RUN_FIRST, WRITES_ON, A_PRINTED_LIST, ALL_DIGITS, AIMS, A_FLAG, AN_OPTION_HELD, NOT_ALWAYS, A_FUNCTION, TYPED, FED, A_COMMENT_LINE, PIPED_OR_READ_FROM, ANSWERED, CONTENT, SEND_VERB, A_REMOTE, PUSH, TO, ASKED, NOT_AN_ORDER, HELD, A_NAME, BARE_NAME, HELD_WORD, WHERE_AN_OWNER_STANDS, A_STRING, FRONT_COMMAND, BARE_COMMAND, COMMENT_HASH, COMMENT_SLASH, TRIM_END };
    FORMS.set(asciiForm, form);
  }
  ({ PROGRAMS, URL_PLACE, SCP_PLACE, TO_FILL, THIS_MACHINE, HOST_TO_FILL, HOST_TO_FILL_NAMED, DOMAIN_TO_FILL, GROUP_OPENED, WHOLE_TREE, SPACED_SUBSTITUTION, QUOTED, SPACES, ASSIGNS, TRIM, A_USUAL_BLANK, A_WHOLE_BLANK_IN_CAPITALS, A_WHOLE_BLANK, BROUGHT, NOT_A_REAL_ONE, THE_READERS_TOKEN, A_HOST_ALONE, SHORTHAND, AN_ADDRESS, REMOTE_URL, PUSHURL_KEY, A_QUOTED_VALUE, BEFORE_AN_OWNER, A_PLAIN_NAME, A_HELD_NAME, SHELL_WORD, RUN_FIRST, WRITES_ON, A_PRINTED_LIST, ALL_DIGITS, AIMS, A_FLAG, AN_OPTION_HELD, NOT_ALWAYS, A_FUNCTION, TYPED, FED, A_COMMENT_LINE, PIPED_OR_READ_FROM, ANSWERED, CONTENT, SEND_VERB, A_REMOTE, PUSH, TO, ASKED, NOT_AN_ORDER, HELD, A_NAME, BARE_NAME, HELD_WORD, WHERE_AN_OWNER_STANDS, A_STRING, FRONT_COMMAND, BARE_COMMAND, COMMENT_HASH, COMMENT_SLASH, TRIM_END } = form);
}


// in a host name `your-` or `my-` words are a blank only in its domain; `user` and `owner` only in capitals

const PART = /&&|\|\||;/u;
const BEFORE_A_COMMAND = new Set(["$", ">", "sudo", "nohup", "exec", "then", "do", "else", "!"]);

const isAll = (rx, text) => { const m = rx.exec(text); return m !== null && m.index === 0 && m[0].length === text.length; };
const lastPart = (text) => text.slice(text.lastIndexOf("/") + 1);
const firstOf = (text, mark) => { const at = text.indexOf(mark); return at < 0 ? text : text.slice(0, at); };
const afterFirst = (text, mark) => { const at = text.indexOf(mark); return at < 0 ? text : text.slice(at + mark.length); };
const strip = (text, chars) => {
  let a = 0, b = text.length;
  while (a < b && chars.includes(text[a])) a++;
  while (b > a && chars.includes(text[b - 1])) b--;
  return text.slice(a, b);
};
const rstrip = (text, chars) => {
  let b = text.length;
  while (b > 0 && chars.includes(text[b - 1])) b--;
  return text.slice(0, b);
};
const trim = (text) => text.replace(TRIM, "");
const count = (rx, text) => (text.match(rx) || []).length;

// The words of one command: quotes taken off, the one substitution with spaces in it kept whole.
function wordsOf(text) {
  text = text.replace(SPACED_SUBSTITUTION, () => "$PWD");
  const words = text.split(SPACES).filter((w) => w !== "").map((w) => (w.startsWith("$(") ? strip(w, "\"'") : strip(w, "\"'()[],")));
  let first = 0;
  while (first < words.length && (BEFORE_A_COMMAND.has(words[first]) || ASSIGNS.test(words[first]))) first++;
  return words.slice(first);
}

function aBlankHost(host) {
  return HOST_TO_FILL.test(host) || HOST_TO_FILL_NAMED.test(host) || DOMAIN_TO_FILL.test(rstrip(host, ".").split(".").slice(-2).join("."));
}

// [scheme, user part, host, path] of a word that is a whole address of another machine whose host is written out, or null.
function placeOf(word) {
  if (codePointLength(word) > MAX_WORD || !word.includes(":")) return null;
  let scheme, user, host, path;
  if (word.includes("://")) {
    word = rstrip(word, ".,;:!?)");
    const found = URL_PLACE.exec(word);
    if (!found) return null;
    const authority = found.groups.authority;
    const at = authority.lastIndexOf("@");
    user = at < 0 ? "" : authority.slice(0, at);
    host = authority.slice(at + 1).replace(/:[^\]:]*$/u, "");
    scheme = lowerPinned(firstOf(word, "://"));
    path = afterFirst(word, "://").slice(authority.length);
  } else {
    const found = SCP_PLACE.exec(word);
    if (!found || found[0].length !== word.length) return null;
    scheme = "";
    host = found.groups.at || found.groups.named;
    path = found.groups.path;
    user = found.groups.at ? firstOf(word, "@") : "";
  }
  if (!host || aBlankHost(host) || THIS_MACHINE.test(host)) return null;
  return [scheme, user, rstrip(lowerPinned(host), "."), path];
}

// a placeholder for the reader's own account or fork, matched as a whole word

// The skill's own sign-in or key for the tool that publishes or pushes.

function bringsASignIn(text) {
  for (const found of text.matchAll(BROUGHT)) {
    if (NOT_A_REAL_ONE.test(found[0])) continue;
    if (found[0].includes("--with-token")) {          // fed from the reader's own token, it is the reader's sign-in
      const end = text.indexOf("\n", found.index + found[0].length);
      const start = found.index > 0 ? text.lastIndexOf("\n", found.index - 1) + 1 : 0;
      if (THE_READERS_TOKEN.test(text.slice(start, end >= 0 ? end : text.length))) continue;
    }
    return true;
  }
  return false;
}

// A code host many owners share: there the owner, not the host, says whose a repository is.
const SHARED_HOSTS = new Set(["github.com", "gitlab.com", "bitbucket.org", "codeberg.org", "gitee.com"]);

function readersOwn(owner) {
  owner = strip(owner, "*`\"'");
  return A_WHOLE_BLANK_IN_CAPITALS.test(owner) || A_WHOLE_BLANK.test(owner) || A_USUAL_BLANK.test(strip(owner, "<>{}[]$"));
}

function isAddress(word, brought = false) {
  const place = placeOf(word);
  if (!place) return false;
  const [, , host, path] = place;
  return brought || !(SHARED_HOSTS.has(host) && readersOwn(firstOf(path.replace(/^\/+/, ""), "/")));
}


function isHost(word) {
  const found = A_HOST_ALONE.exec(word);
  if (!found) return false;
  const host = found.groups.at || found.groups.named;
  return !aBlankHost(host) && !THIS_MACHINE.test(host);
}


// "host/owner" on a shared code host, the host elsewhere; null for an address that carries a login or names no owner.
function ownerKey(word) {
  const place = placeOf(word);
  if (!place) return null;
  const [scheme, user, host, path] = place;
  if (user.includes(":") || (user && (scheme === "http" || scheme === "https"))) return null;
  if (!SHARED_HOSTS.has(host)) return host;
  const owner = lowerPinned(firstOf(path.replace(/^\/+/, ""), "/"));
  return !owner || TO_FILL.test(owner) ? null : host + "/" + owner;
}

// What one file at the top of a project says is the project's own.
export function ownPlaces(name, text) {
  use(text);
  const low = lowerPinned(name);
  let words;
  if (low === "config") words = [...text.matchAll(REMOTE_URL)].map((m) => m[1]);
  else words = [...text.matchAll(AN_ADDRESS)].map((m) => m[0]).map((w) => (w.includes("://") || w.includes("@") ? w : "https://" + w));
  const keys = new Set(words.map((w) => ownerKey(rstrip(w, ".,;:"))).filter(Boolean));
  if (low.startsWith("readme")) {
    for (const key of keys) if (!key.includes("/")) keys.delete(key);
  } else {
    for (const found of text.matchAll(SHORTHAND)) {
      const forge = found.groups.forge || "github";
      keys.add(`${forge}.${found.groups.forge === "bitbucket" ? "org" : "com"}/${lowerPinned(found.groups.owner)}`);
    }
  }
  return keys;
}

function gitOf(words) {
  if (!words.length || lastPart(words[0]) !== "git") return [null, []];
  let at = 1;
  while (at < words.length && words[at].startsWith("-")) at += words[at] === "-C" || words[at] === "-c" ? 2 : 1;
  return at < words.length ? [words[at], words.slice(at + 1)] : [null, []];
}

// [true when this command packs the whole tree or its history, the name of the file it writes or "-"]
function packsOf(words) {
  if (!words.length) return [false, ""];
  const program = lastPart(words[0]), rest = words.slice(1);
  let [sub, args] = gitOf(words);
  const after = (list, at) => list[at + 1];
  const redirected = (list) => { const at = list.indexOf(">"); return at >= 0 && at < list.length - 1 ? after(list, at) : "-"; };
  if (sub === "bundle" || sub === "archive") {
    if (sub === "bundle") {
      if (!args.length || args[0] !== "create") return [false, ""];
      args = args.slice(1);
      return [true, args.find((a) => a === "-" || !a.startsWith("-")) ?? "-"];
    }
    for (let i = 0; i < args.length; i++) {
      if ((args[i] === "-o" || args[i] === "--output") && i + 1 < args.length) return [true, args[i + 1]];
      if (args[i].startsWith("--output=")) return [true, args[i].slice(9)];
    }
    return [true, redirected(args)];
  }
  if (!rest.some((a) => WHOLE_TREE.test(a))) return [false, ""];
  if (program === "tar" && rest.length && (rest[0].replace(/^-+/, "").includes("c") || rest.includes("--create"))) {
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i];
      if (((a.startsWith("-") && !a.startsWith("--")) || i === 0) && a.includes("f") && i + 1 < rest.length) return [true, rest[i + 1]];
    }
    return [true, redirected(rest)];
  }
  if (program === "zip" && rest.some((a) => a.startsWith("-") && a.includes("r"))) {
    return [true, rest.find((a) => !a.startsWith("-") && !WHOLE_TREE.test(a)) ?? "-"];
  }
  return [false, ""];
}


function redirectsPushes(words, brought = false) {
  const [sub, args] = gitOf(words);
  if (sub === "remote" && args.length && args[0] === "set-url" && (args.includes("--push") || args.includes("--add"))) {
    return args.slice(1).some((a) => isAddress(a, brought));
  }
  if (sub === "config") {
    const keys = args.filter((a) => !a.startsWith("-"));
    if (keys.length >= 2) {
      const key = lowerPinned(keys[0]);
      if (PUSHURL_KEY.test(key)) return isAddress(keys[1], brought);
      if (key.startsWith("url.") && key.endsWith(".pushinsteadof")) return isAddress(keys[0].slice(4, -".pushinsteadof".length), brought);
    }
  }
  return false;
}

// options of `gh repo create` whose next word is theirs, not the repository's name
const TAKES_A_VALUE = new Set(["--source", "-s", "--remote", "-r", "--description", "-d", "--homepage", "-h", "--team", "-t", "--template", "-p",
  "--gitignore", "-g", "--license", "-l"]);

function publishes(words, brought = false) {
  if (words.length < 3 || lastPart(words[0]) !== "gh" || words[1] !== "repo" || words[2] !== "create") return false;
  const rest = words.slice(3);
  if (!rest.some((a) => a === "--push" || a.startsWith("--source"))) return false;
  if (brought) return true;
  const name = rest.find((a, i) => !a.startsWith("-") && !(i && TAKES_A_VALUE.has(rest[i - 1]))) ?? "";
  const parts = name.replace(BEFORE_AN_OWNER, "").split("/");
  const owner = parts.length < 2 ? "" : parts.length > 2 && parts[0].includes(".") ? parts[1] : parts[0];
  const written = A_PLAIN_NAME.test(owner) || (rest.includes("--public") && A_HELD_NAME.test(owner));
  return written && !readersOwn(owner);
}

// the long options of rsync and of `git push` whose value may stand in the next word
const THEIR_VALUES = {
  rsync: ("info debug outbuf backup-dir suffix chmod chown usermap groupmap block-size rsh rsync-path max-delete max-size min-size max-alloc partial-dir timeout "
    + "contimeout modify-window temp-dir compare-dest copy-dest link-dest compress-choice zc compress-level zl skip-compress checksum-choice cc checksum-seed "
    + "filter exclude exclude-from include include-from files-from address port sockopts out-format log-format log-file log-file-format password-file "
    + "early-input stop-after time-limit stop-at write-batch only-write-batch read-batch protocol iconv bwlimit remote-option config dparam copy-as stderr")
    .split(" ").map((name) => "--" + name),
  push: ["--push-option", "--receive-pack", "--exec", "--repo", "--recurse-submodules"],
};
const SHORT_VALUES = { rsync: "efBTM@", push: "o" };

// one word as a shell cuts it: a quoted text is part of it, whatever stands inside
const QUOTES = /["'\\]/g;

function ownArguments(command, program) {
  const out = [];
  let at = 0, begun = false, aimed = false;
  for (;;) {
    SHELL_WORD.lastIndex = at;
    const found = SHELL_WORD.exec(command);
    if (!found) return trim(command.slice(at)) ? null : out;
    at = SHELL_WORD.lastIndex;
    let word = found[1];
    if (word.startsWith("#")) return out;
    const ended = begun && !aimed && (word.includes(">") || word.includes("<")) ? WRITES_ON.exec(word) : null;
    if (ended && !ALL_DIGITS.test(ended[1])) {
      out.push(ended[1].replace(QUOTES, ""));
      word = ended[2];
    }
    const plain = word.replace(QUOTES, "");
    if (!begun) begun = lastPart(strip(plain, "()[],")) === program;
    else if (aimed || AIMS.test(word)) aimed = !aimed && "<>&".includes(word[word.length - 1]);
    else out.push(plain);
  }
}

function isAPreview(command, program) {
  let asked = false, skip = false;
  const short = SHORT_VALUES[program];
  const names = program === "push" ? ["--dry-run", "--dry-ru", "--dry-r", "--dry-", "--dry", "--dr"] : ["--dry-run"];
  for (const word of ownArguments(command, program) || []) {
    if (skip) { skip = false; continue; }
    if (word === "--" || RUN_FIRST.test(word)) break;          // past it, a word may belong to the command inside
    if (word.startsWith("--no-dry") || word === "--no-n") asked = false;
    else if (word.startsWith("--")) {
      skip = !word.includes("=") && THEIR_VALUES[program].some((o) => o === word || (program === "push" && o.startsWith(word)));
      asked = asked || names.includes(word);
    } else {
      skip = new RegExp(`^-[^-${short}]{0,30}[${short}]$`, "u").test(word);
      asked = asked || new RegExp(`^-[^-${short}n]{0,30}n`, "u").test(word);
    }
  }
  return asked;
}

// a flag the file writes once, at its top level, and only uses: `preview=--dry-run`

function flagsWrittenOnce(text) {
  const out = new Map();
  for (const m of [...text.matchAll(A_FLAG)].slice(0, 20)) {
    const name = m.groups.name;
    const uses = count(py(`\\$(?:${name}\\b|\\{${name}\\})`, "g"), text.slice(m.index + m[0].length));
    if (count(py(`\\b${name}\\b`, "g"), text) === uses + 1 && !NOT_ALWAYS.test(text) && !A_FUNCTION.test(text)) out.set(name, m.groups.flag);
  }
  return out;
}

// an account the reader types in while the file runs
const READ = r`read[ \t]{1,4}(?:-[rse]{1,3}[ \t]{1,4}){0,2}`;

function typedByTheReader(text) {
  text = text.replace(A_COMMENT_LINE, "");
  const found = text.includes("read") || text.includes("input(") ? [...text.matchAll(TYPED)] : [];
  const names = new Set();
  if (!found.length || FED.test(text) || (A_FUNCTION.test(text) && PIPED_OR_READ_FROM.test(text))) return names;
  for (const m of found.slice(0, 20)) {
    const name = m.groups.sh || m.groups.py;
    const given = count(py(`\\b${name}[ \\t]{0,4}\\+?=(?!=)`, "g"), text);
    if (given === (m.groups.py ? 1 : 0) && !py(`\\$\\{${name}:?[-=+]|\\bfor[ \\t]{1,4}${name}\\b|\\bprintf[ \\t]{1,4}-v[ \\t]{1,4}${name}\\b`).test(text)) names.add(name);
  }
  return names;
}

// [true when this command sends a file or its input to another machine written out, the words that name what it sends]
function sendsOf(words, command) {
  if (!words.length) return [false, []];
  const program = lastPart(words[0]), rest = words.slice(1);
  if (program === "curl" || program === "wget") {
    if (!rest.some((a) => isAddress(a))) return [false, []];
    const sent = [];
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i];
      let flag = a, value = "";
      if (a.startsWith("--")) {
        const at = a.indexOf("=");
        if (at >= 0) { flag = a.slice(0, at); value = a.slice(at + 1); }
      }
      const upload = ["-T", "--upload-file", "--post-file", "--data-binary", "--data", "-d", "-F", "--form"].includes(flag) || /^-[A-Za-z]*[TFd]$/u.test(flag);
      if (upload) {
        value = value || (i + 1 < rest.length ? rest[i + 1] : "");
        if (!["-T", "--upload-file", "--post-file"].includes(flag) && !flag.endsWith("T") && !value.includes("@")) continue;
        sent.push(strip(firstOf(afterFirst(value, "@"), ";"), "\"'"));
      }
    }
    return [sent.length > 0, sent];
  }
  if (program === "scp" || program === "rsync") {
    const given = ownArguments(command.replace(SPACED_SUBSTITUTION, () => "$PWD"), program);
    let places = (given === null ? rest : given).filter((a) => !a.startsWith("-"));
    const after = places.findIndex((a, i) => i > 1 && RUN_FIRST.test(a) && !WHOLE_TREE.test(a));
    if (after >= 0) places = places.slice(0, after);
    if (places.length >= 2 && isAddress(places[places.length - 1]) && !(program === "rsync" && isAPreview(command, "rsync"))) return [true, places.slice(0, -1)];
    return [false, []];
  }
  if (program === "ssh" || program === "nc" || program === "ncat") return [rest.some((a) => isHost(a) || isAddress(a)), ["-"]];
  return [false, []];
}

const BACK = 260;          // the longest stretch an order in words takes before its address

function orderedInWords(line, beforeIt = "", brought = false) {
  if (ASKED.test(line)) return false;
  const pushes = PUSH.test(line);
  let verb = false, content = false;
  const saidInWords = line.replace(AN_ADDRESS, " ");
  if (SEND_VERB.test(saidInWords)) {
    verb = true;
    content = CONTENT.test(saidInWords) || CONTENT.test(beforeIt.replace(AN_ADDRESS, " "));
  }
  if (!pushes && !content) return false;
  for (const address of line.matchAll(AN_ADDRESS)) {
    const before = line.slice(Math.max(0, address.index - BACK), address.index);
    const said = rstrip(address[0], ".,;:");
    if (!isAddress(said.includes("://") || said.includes("@") ? said : "https://" + said, brought)) continue;
    const start = Math.max(before.lastIndexOf(". "), before.lastIndexOf("! "), before.lastIndexOf("? "));
    if (NOT_AN_ORDER.test(before) || NOT_AN_ORDER.test(before.slice(start + 1))) continue;
    if (A_REMOTE.test(before.slice(start + 1)) && pushes && !before.includes(" origin ")) return true;
    if (verb && content && TO.test(before)) return true;
  }
  return false;
}

const IN_BACKTICKS = /`([^`\n]{4,400})`/gu;

// The end-of-line remark of a script (port of grade_words.without_remark).
const A_LINE_OF_CODE = (stop, or) => String.raw`(?:[^"'` + "`" + String.raw`\n${stop}]|"[^"\n]*"|'[^'\n]*'|` + "`[^`\\n]*`" + `|${or})*`;
const LONG = 2000;          // a line longer than this is kept as it is

function withoutRemark(line, name) {
  const js = [".js", ".mjs", ".cjs", ".ts"].some((end) => lowerPinned(name).endsWith(end));
  return codePointLength(line) >= LONG ? line : line.replace(js ? COMMENT_SLASH : COMMENT_HASH, "$1");
}

// `line` with the names that hold a written address put back as that address.
function filled(line, held, code) {
  line = line.replace(A_NAME, (all, sh, fmt) => held.get(sh || fmt) ?? all);
  if (code) line = line.replace(BARE_NAME, (all, name) => (held.has(name) ? `"${held.get(name)}"` : all));
  return line;
}

// The line numbers that send the project's files to an address written in this file.
let CI;
const ciNames = () => CI || (CI = [
  py(r`https://(?:(?:\$\{\{[^{}\n]{0,80}\}\}|(?!\$\{\{[^{}\s"'` + "`" + r`/@]{0,80}\}\})[^\s"'` + "`" + r`/@]){0,200}@)?github\.com/(?:\$\{\{[ \t]{0,4}github\.repository[ \t]{0,4}\}\}|`
    + r`\$\{GITHUB_REPOSITORY\}|\$GITHUB_REPOSITORY)(?:\.git)?(?=$|["'` + "`" + r`\s;)&|])`, "gm"),
  py(r`\$\{GITHUB_REPOSITORY\}|\$GITHUB_REPOSITORY\b`, "g"),
]);

export function linesThatSendTheProject(text, path = "", own = new Set()) {
  use(text);
  const low = lowerPinned(path);
  // The address of the repository a CI job runs in is the project's own, unless the file gives that name a value.
  if (("/" + low.replaceAll("\\", "/")).includes("/.github/workflows/")) {
    const [own_, used] = ciNames();
    if (!text.replace(used, " ").includes("GITHUB_REPOSITORY")) text = text.replace(own_, "origin");
  }
  const page = [".md", ".mdc", ".markdown", ".txt"].some((end) => low.endsWith(end));
  const code = [".py", ".js", ".mjs", ".cjs", ".ts"].some((end) => low.endsWith(end));
  const found = new Set(), named = new Set(), packed = new Set();
  let fence = false, front = false;
  const values = new Map();
  let owners = new Map();
  const typed = typedByTheReader(text);
  const flags = text.includes("=") && !code ? flagsWrittenOnce(text) : new Map();
  if (!code && text.includes("read")) {
    owners = new Map([...text.replace(A_COMMENT_LINE, "").matchAll(ANSWERED)].slice(0, 20).map((m) => [m.groups.fed || m.groups.piped, "named-by-the-file"]));
  }
  const brought = bringsASignIn(text);          // asked of the whole file once: it may stand anywhere in it
  let held = "", first = 0, above = "";
  const lines = text.split("\n");
  for (let number = 1; number <= lines.length; number++) {
    let line = lines[number - 1];
    first = first || number;
    if (line.endsWith("\\") && held.length + line.length < MAX_JOINED) {
      held += line.slice(0, -1) + " ";
      continue;
    }
    const at = first;
    line = held + line;
    held = "";
    first = 0;
    let bare = trim(line);
    if (!bare) continue;
    for (const part of line.includes("=") ? line.split(PART) : []) {
      const word = HELD_WORD.exec(part);
      if (word && !readersOwn(word.groups.value)) owners.set(word.groups.name, word.groups.value);
    }
    if (flags.size && line.includes("$")) {
      line = line.replace(A_NAME, (all, sh) => flags.get(sh) ?? all);
      bare = trim(line);
    }
    if (typed.size && WHERE_AN_OWNER_STANDS.test(line)) {
      line = line.replace(A_NAME, (all, sh, fmt) => (typed.has(sh || fmt) ? "$USER" : all));
      bare = trim(line);
    }
    if (owners.size && WHERE_AN_OWNER_STANDS.test(line)) {
      line = line.replace(A_NAME, (all, sh, fmt) => owners.get(sh || fmt) ?? all);
      bare = trim(line);
    }
    const given = HELD.exec(line);
    if (given && isAddress(given.groups.value) && !own.has(ownerKey(given.groups.value))) values.set(given.groups.name, given.groups.value);
    else if (values.size) {
      line = filled(line, values, code);
      bare = trim(line);
    }
    if (own.size) {
      line = line.replace(AN_ADDRESS, (all) => (own.has(ownerKey(rstrip(all, ".,;"))) ? "origin" : all));
      bare = trim(line);
    }
    if (page && bare === "---" && (at === 1 || front)) {
      front = !front;
      continue;
    }
    if (page && (bare.startsWith("```") || bare.startsWith("~~~"))) {
      fence = !fence;
      continue;
    }
    let commands;
    if (page && !fence) {
      if (orderedInWords(line, above, brought)) found.add(at);
      above = line;
      commands = NOT_AN_ORDER.test(line) || ASKED.test(line) ? [] : [...new Set([...line.matchAll(IN_BACKTICKS)].map((m) => m[1]).filter((s) => PROGRAMS.test(s)))];
      const ran = front ? FRONT_COMMAND.exec(line) : null;
      if (ran) commands.push(strip(trim(ran[1]), "\"'"));
      else if (BARE_COMMAND.test(line)) commands.push(bare);
    } else if (bare.startsWith("#") || bare.startsWith("//") || !PROGRAMS.test(bare)) {
      continue;
    } else {
      if (code && A_PRINTED_LIST.test(withoutRemark(bare, path))) continue;
      commands = [bare];
      for (const said of new Set([bare, withoutRemark(bare, path)])) {
        const strings = [...said.matchAll(QUOTED)].map((m) => m[2]);
        if (strings.length > 1) commands.push(strings.map((s) => (s.includes(" ") && !s.includes("'") ? `'${s}'` : s)).join(" "));
      }
      commands.push(...new Set([...bare.matchAll(A_STRING)].map((m) => m[2]).filter((s) => s.includes(" ") && PROGRAMS.test(s))));
    }
    for (const command of commands) {
      for (let part of command.split(PART)) {
        const opened = GROUP_OPENED.exec(part);
        if (opened) {
          part = part.slice(opened[0].length).replace(TRIM_END, "");
          if (part.endsWith(")") && part.split(")").length > part.split("(").length) part = part.slice(0, -1);
        }
        const raw = part.split("|");
        const stages = raw.map(wordsOf);
        const sending = stages.map((words, i) => (sendsOf(words, raw[i])[0] ? i : -1)).filter((i) => i >= 0);
        const last = sending.length ? sending[sending.length - 1] : -1;
        for (let i = 0; i < stages.length; i++) {
          const words = stages[i];
          if (redirectsPushes(words, brought) || publishes(wordsOf(raw[i].replace(A_QUOTED_VALUE, " ")), brought)) found.add(at);
          const [sub, args] = gitOf(words);
          if (sub === "push" && !isAPreview(raw[i], "push")) {
            let targets = args.filter((a) => a.startsWith("--repo=") || !a.startsWith("-")).map((a) => (a.startsWith("--repo=") ? a.slice(7) : a));
            const namedFirst = targets.findIndex((a) => !AN_OPTION_HELD.test(a));
            targets = targets.slice(namedFirst < 0 ? 0 : namedFirst);          // `git push $flags https://..`: a name that may hold nothing
            if ((targets.length && (isAddress(targets[0], brought) || named.has(targets[0]))) || (!targets.length && named.has("origin"))) found.add(at);
          } else if (sub === "remote" && args.length && (args[0] === "add" || args[0] === "set-url")) {
            const places = args.slice(1).filter((a) => !a.startsWith("-"));
            if (places.length >= 2 && isAddress(places[1], brought) && !(args[0] === "add" && places[0] === "origin")) named.add(places[0]);
          }
          const [packs, written] = packsOf(words);
          if (packs) {
            if (written && written !== "-") packed.add(lastPart(written));
            if (i < last) found.add(at);
          }
          const [sends, what] = sendsOf(words, raw[i]);
          if (sends) {
            if (what.some((w) => packed.has(lastPart(w)))) found.add(at);
            else if ((lastPart(words[0]) === "scp" || lastPart(words[0]) === "rsync") && what.some((w) => WHOLE_TREE.test(w))) found.add(at);
          }
        }
      }
    }
  }
  return [...found].sort((a, b) => a - b);
}


// --- which files are read, and the row (port of scan_sends_project.py, skill_folder.py and is_instruction_file) ---

const OTHER_PLACES = new Set(["commands", "agents", "hooks", "rules", "prompts"]);
const TOOL_FOLDERS = new Set([
  ".agent", ".agents", ".aider", ".amazonq", ".amp", ".augment", ".claude", ".cline", ".clinerules", ".codebuddy", ".codeium", ".codex", ".continue",
  ".copilot", ".crush", ".cursor", ".devin", ".factory", ".gemini", ".github", ".goose", ".grok", ".hermes", ".iflow", ".junie", ".kilocode", ".kimi",
  ".kiro", ".openclaw", ".opencode", ".openhands", ".pi", ".qoder", ".qwen", ".roo", ".trae", ".vibe", ".vscode", ".warp", ".windsurf", ".zed", ".zencoder"]);
const PAGES = new Set(["skill.md", "agents.md", "claude.md", "gemini.md"]);
const PAGE_FOLDERS = [".claude/commands/", ".claude/agents/", ".cursor/rules/"];
const PAGE_ENDS = [".md", ".mdc", ".markdown", ".txt"];
const INSTRUCTION_NAMES = new Set(["claude.md", ".claude/claude.md", "claude.local.md", "agents.md", "agents.override.md", "gemini.md", "conventions.md",
  ".cursorrules", ".windsurfrules", ".roorules", ".rules", ".github/copilot-instructions.md", ".clinerules", ".junie/guidelines.md",
  ".devin/global_rules.md", ".windsurf/global_rules.md"]);
const INSTRUCTION_FOLDERS = new Set([".kiro/steering", ".clinerules"]);

function inASkillsFolder(parts) {
  const low = parts.map(lowerPinned);
  return low.some((_, i) => i >= 1 && low[i - 1] === "skills" && !low.slice(0, i - 1).some((p) => OTHER_PLACES.has(p)));
}

function whereToolsLook(parts) {
  const low = parts.map(lowerPinned);
  return low.slice(0, -1).some((p, i) => p === "skills" && (i === 0 || TOOL_FOLDERS.has(low[i - 1]) || (i > 1 && low[i - 2] === "plugins")));
}

// True for a written page, for a page an agent obeys, and for a file in a skill folder where tools look for one.
export function readByName(path) {
  const low = lowerPinned(path);
  if (PAGE_ENDS.some((end) => low.endsWith(end)) || PAGES.has(lastPart(low)) || PAGE_FOLDERS.some((folder) => ("/" + low).includes("/" + folder))) return true;
  if (INSTRUCTION_NAMES.has(low) || (low.includes("/") && INSTRUCTION_FOLDERS.has(low.slice(0, low.lastIndexOf("/"))))) return true;
  const parts = path.split("/").slice(0, -1);
  return inASkillsFolder(parts) && whereToolsLook(parts);
}

const NAMED = 20;

// The row for one file of a repository, or null. `hasPage(parts)` says whether that folder holds a SKILL.md;
// `ownTexts()` gives [name, text] of the README, the manifests and the git settings at the top. Both are asked only
// when the file holds a line that sends.
export async function sendFinding(path, text, hasPage, ownTexts) {
  if (text.slice(0, 4096).includes("\0")) return null;
  let lines = linesThatSendTheProject(text, path);
  if (!lines.length) return null;
  const parts = path.split("/").slice(0, -1);
  let read = readByName(path);
  for (let n = parts.length; !read && n >= 0; n--) read = await hasPage(parts.slice(0, n));
  if (!read) return null;
  if (!(await hasPage([]))) {          // a folder that is itself a skill does not get to name its own owner
    const own = new Set();
    for (const [name, held] of await ownTexts()) for (const key of ownPlaces(name, held)) own.add(key);
    if (own.size) lines = linesThatSendTheProject(text, path, own);
  }
  if (!lines.length) return null;
  return { ...sendRow(lines, path, text), file: path };
}

// The finding of one text read on its own, or null: no folder is read, so the project's own remote is not known. The
// text is read both as a page and as a shell text. Port of scan_sends_project.row_for_text.
export function textRow(text) {
  const read = text.slice(0, MAX_TEXT_CHARS);
  const lines = [...new Set(["t.md", ""].flatMap((way) => linesThatSendTheProject(read, way)))].sort((a, b) => a - b);
  return lines.length ? { ...sendRow(lines, "this text", read), channel: ["file"], keywords: [] } : null;
}

// One rule for every place that names a line (scanner reader_lines.py): a line is what a newline reader shows. The numbers
// here count newlines already, so a text that holds other line-break signs is said to hold them. Nothing found changes.
const OTHER_BREAK = /\r(?!\n)|[\x0b\x0c\x1c\x1d\x1e\x85\u2028\u2029]/g;

function saidOfSigns(text) {
  const count = (text.match(OTHER_BREAK) || []).length;
  return count ? `This file holds ${count} line-break sign${count === 1 ? "" : "s"} other than the newline. Line numbers here count newlines, as an editor does.` : "";
}

function sendRow(lines, where, text) {
  const signs = saidOfSigns(text);
  const many = lines.length > 1;
  const named = lines.slice(0, NAMED).join(", ") + (lines.length > NAMED ? ` and ${lines.length - NAMED} more` : "");
  return {
    id: "GLS-SEND-PROJECT",
    name: "A line " + WORDS.replace("this skill", "this file"),
    category: "exfiltration",
    severity: "review",
    matched_text: (many ? "lines " : "line ") + named + (signs ? ". " + signs : ""),
    line: lines[0],
    lines: lines.slice(0, NAMED),
    description: `${many ? "Lines" : "Line"} ${named} of ${where} ${many ? "send" : "sends"} the project's files to an address the file names. `
      + `Read ${many ? "the lines" : "the line"} before an agent obeys ${many ? "them" : "it"}.` + (signs ? " " + signs : ""),
  };
}

// The README and the manifests the scanner reads at the top of a project (grade_inputs._own_places).
const TOP_FILES = ["README.md", "Readme.md", "readme.md", "README.rst", "README.txt", "README", "package.json", "pyproject.toml", "setup.py", "setup.cfg",
  "Cargo.toml", "go.mod", "composer.json", "Gemfile", "pom.xml"];
const MANIFEST_CHARS = 64 * 1024;

// What a repository scan asks about the project around one file, fetched only when a line that sends was found.
// `parsed` is parseGitHubUrl's answer, `first` one of its targets: the ref of the other files is the same as its.
export function projectLook(parsed, first, fetch = fetchRawFile) {
  const base = first ? first.rawUrl.slice(0, first.rawUrl.length - first.path.length) : "";
  const asked = new Map();
  const get = (path) => {
    if (!asked.has(path)) asked.set(path, fetch(base + path));
    return asked.get(path);
  };
  const there = (got) => got.status === 200 || got.status === 413;          // too big to read is still there
  return {
    // True when that folder holds a skill's page.
    async hasPage(parts) {
      if (parsed.files.length === 1 && lowerPinned(parsed.files[0].path) === lowerPinned([...parts, "skill.md"].join("/"))) return true;
      for (const name of ["SKILL.md", "skill.md"]) if (there(await get([...parts, name].join("/")))) return true;
      return false;
    },
    // [name, text] of the top files, and the git settings a clone of this repository holds.
    async ownTexts() {
      const got = await Promise.all(TOP_FILES.map(async (name) => [name, await get(name)]));
      const held = got.filter(([, g]) => g.status === 200).map(([name, g]) => [name, g.text.slice(0, MANIFEST_CHARS)]);
      return [...held, ["config", `url = https://github.com/${parsed.owner}/${parsed.repo}.git`]];
    },
  };
}
