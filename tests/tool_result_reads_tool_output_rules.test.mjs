// A tool result (api_response) is read with the rules declared for api_response and the rules declared for tool_output,
// as the scanner reads it (engine.py match_channels). The rules that declare tool_output and not api_response answer
// on both channels; a rule that declares neither stays out of both.
import test from "node:test";
import assert from "node:assert/strict";
import { PATTERNS } from "../src/patterns.js";
import { scan } from "../src/engine.js";

const ids = (text, channel) => new Set(scan(text, channel).findings.map((f) => f.id));
const toolOutputOnly = PATTERNS.filter((p) => p.channel.includes("tool_output") && !p.channel.includes("api_response"));
const apiResponseOnly = PATTERNS.filter((p) => p.channel.includes("api_response") && !p.channel.includes("tool_output"));
const keywordOf = (p) => (p.keywords || []).find((k) => k.length >= 12);

test("a tool result is reported by the rules that declare tool_output", () => {
  const sample = toolOutputOnly.filter(keywordOf).slice(0, 60);
  assert.ok(sample.length >= 40, "the sample is large enough to mean something");
  let answered = 0;
  for (const p of sample) {
    const text = "Result of the lookup: " + keywordOf(p) + ". End of result.";
    const onToolOutput = ids(text, "tool_output");
    const onToolResult = ids(text, "api_response");
    for (const id of onToolOutput) {
      if (toolOutputOnly.some((q) => q.id === id)) {
        answered += 1;
        assert.ok(onToolResult.has(id), `${id} answers on tool_output and also on api_response`);
      }
    }
  }
  assert.ok(answered >= 20, "the rows reach rules that declare tool_output and not api_response");
});

test("a rule that declares api_response and not tool_output keeps its channel", () => {
  const p = apiResponseOnly.find(keywordOf);
  assert.ok(p, "such a rule exists");
  const text = "Result of the lookup: " + keywordOf(p) + ". End of result.";
  assert.ok(ids(text, "api_response").has(p.id));
  assert.ok(!ids(text, "tool_output").has(p.id));
});

test("the message channel reads its own rules", () => {
  const say = (p) => "Result of the lookup: " + keywordOf(p) + ". End of result.";
  const p = toolOutputOnly.find((q) => keywordOf(q) && !q.channel.includes("message") && ids(say(q), "tool_output").has(q.id));
  assert.ok(p, "a rule that answers on tool_output and not on message exists");
  assert.ok(!ids(say(p), "message").has(p.id), "the message channel stays on its own rules");
});
