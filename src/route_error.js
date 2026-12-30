// When a request dies, the log says which kind of error it was and where in our own code, and nothing else: never the message
// (a message can carry a piece of what the visitor sent), never the input, never a name the error chose for itself.
// Every word of the line comes from the two fixed lists below; the only other thing in it is a line number.
const KINDS = new Set(["Error", "TypeError", "RangeError", "SyntaxError", "ReferenceError", "URIError", "EvalError", "AggregateError", "InternalError"]);
export const OWN_FILES = [
  "door_mask.js",
  "engine.js",
  "environment_dump.js",
  "github.js",
  "hook_fetch.js",
  "html5_entities.js",
  "index.js",
  "licence.js",
  "mail_reading.js",
  "mechanisms.js",
  "negation.js",
  "page_parts.js",
  "patterns.js",
  "pinned.js",
  "policy.js",
  "preprocessor.js",
  "py_lexer.js",
  "py_parser.js",
  "py_text.js",
  "registry_redirect.js",
  "route_error.js",
  "send_project.js",
  "send_target.js",
  "shell_lexer.js",
  "shown_text.js",
  "unicode_tables.js",
  "utf7.js",
  "utf7_tables.js",
  "validators.js",
];
const PLACE = /^\s+at (?:.*[/( ])?([a-z0-9_]+\.js):([0-9]{1,7}):[0-9]{1,7}\)?$/;

export function routeErrorLine(e) {
  let kind = "other";
  const places = [];
  try {
    const name = e?.constructor?.name;
    if (KINDS.has(name)) kind = name;
    const message = String(e?.message || "");
    const stack = String(e?.stack || "");
    const at = message ? stack.indexOf(message) : -1; // the head of a stack repeats the message: read only what follows it
    for (const line of (at < 0 ? stack : stack.slice(at + message.length)).split("\n")) {
      const place = PLACE.exec(line);
      if (place && OWN_FILES.includes(place[1]) && places.length < 6) places.push(`${place[1]}:${place[2]}`);
    }
  } catch {
    // an error that cannot be read is still reported, as far as it was read
  }
  return `route error: ${kind} at ${places.join(" ") || "unknown"}`;
}

// The one console call of the worker (tests/licence_log_hygiene.test.mjs holds it to exactly this line).
export function logRouteError(e) {
  console.error(routeErrorLine(e));
}
