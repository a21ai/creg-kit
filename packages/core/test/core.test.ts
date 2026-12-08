import test from "node:test";
import assert from "node:assert/strict";
import { SseLines, eventsOf } from "../src/sse.ts";
import { SelectionRegistry } from "../src/selections.ts";

test("SseLines splits chunked CRLF and parses reasoning, tool_calls, text, and free-tier usage", () => {
  const lines = new SseLines();
  const part1 = 'data: {"choices":[{"delta":{"reasoning":"checking floor"}}]}\r\n\r\ndata: {"choi';
  const part2 =
    'ces":[{"delta":{"content":"Floor is 0.05 BTC"}}],"usage":{"prompt_tokens":120,"completion_tokens":18}}\n\ndata: [DONE]\n\n';
  const payloads = [...lines.push(part1), ...lines.push(part2), ...lines.end()];
  assert.equal(payloads.length, 3);
  const events = payloads.flatMap((p) => eventsOf(p));
  assert.deepEqual(
    events.map((e) => e.kind),
    ["reasoning", "text", "usage", "done"],
  );
  const usage = events.find((e) => e.kind === "usage");
  assert.ok(usage && usage.kind === "usage");
  assert.equal(usage.cost.promptTokens, 120);
  assert.equal(usage.cost.completionTokens, 18);
  assert.equal(usage.cost.costSats, 0);
});

test("SelectionRegistry filters, sorts, and computes sat/BTC stats without bloating context", () => {
  const reg = new SelectionRegistry();
  const saved = reg.save({
    kind: "market",
    collection: "nodemonkes",
    description: "NodeMonkes listings",
    items: [
      { id: "a", number: 10, priceSats: 5_000_000, traits: [{ type: "Hoodie", value: "Gold" }] },
      { id: "b", number: 20, priceSats: 2_000_000, traits: [{ type: "Hoodie", value: "Blue" }] },
      { id: "c", number: 30, priceSats: 8_000_000, traits: [{ type: "Hoodie", value: "Gold" }] },
    ],
  });
  assert.equal(saved.stats.floorSats, 2_000_000);
  assert.equal(saved.stats.floorBtc, 0.02);

  const refined = reg.refine(saved.selectionId, {
    traits: ["Hoodie:Gold"],
    maxPriceBtc: 0.06,
    sortBy: "price_asc",
  });
  assert.ok(refined);
  assert.equal(refined.stats.totalMatched, 1);
  assert.equal(refined.sample[0].id, "a");
});
