import assert from "node:assert/strict";
import test from "node:test";
import { bridgeStory } from "../src/app/bridgeStory.ts";

const effects = [
  { key: "price_list", label: "List price" },
  { key: "price_discount", label: "Discounts" },
  { key: "volume", label: "Volume" },
  { key: "mix_1", label: "Mix: Model" },
  { key: "mix_2", label: "Mix: Finish" },
];

test("the story combines price and mix, then names the leading gain and offset", () => {
  assert.deepEqual(bridgeStory("Sales", effects, { prior: 0, current: 1200, values: [2000, -1500, -300, 600, 400] }), {
    headline: "Sales rose by 1,200",
    detail: "Product mix added 1,000. Volume subtracted 300.",
  });
});

test("a loss-making margin bridge leads with the decline, even with a larger individual gain", () => {
  const margin = [{ key: "cost_rate", label: "Unit cost" }, effects[2], effects[3]];
  assert.deepEqual(bridgeStory("Margin", margin, { prior: -30, current: -37, values: [-19, 22, -10] }), {
    headline: "Margin fell by 7",
    detail: "Unit cost subtracted 19. Volume added 22.",
  });
});

test("flat totals can have offsets or no movement", () => {
  assert.deepEqual(bridgeStory("Sales", effects, { prior: 90, current: 90, values: [6, 3, -9, 0, 0] }), {
    headline: "Sales held steady at 90",
    detail: "Like-for-like price added 9. Volume subtracted 9.",
  });
  assert.equal(bridgeStory("Sales", [], { prior: 0, current: 0, values: [] }).detail, "");
});

test("one-sided effects are ranked and never repeated", () => {
  const detail = (values: number[]) => bridgeStory("Sales", effects, { prior: 0, current: 100, values }).detail;
  assert.equal(detail([10, 0, 90, 0, 0]), "Volume added 90. Like-for-like price added 10.");
  assert.equal(detail([0, 0, 100, 0, 0]), "Volume added 100.");
});
