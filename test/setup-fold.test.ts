import assert from "node:assert/strict";
import { test } from "node:test";
import { foldSetup, type SetupFold, type SetupFoldEvent } from "../src/app/setupFold.ts";

const after = (...events: SetupFoldEvent[]): SetupFold => events.reduce(foldSetup, "required" as SetupFold);
const calculated = { type: "calculated" } as const;
const failed = { type: "failed" } as const;
const toggle = { type: "toggle" } as const;
const changed = { type: "standing", current: false } as const;
const current = { type: "standing", current: true } as const;

test("a setup folds when its calculation succeeds, and stays folded while the result is its own", () => {
  assert.equal(after(calculated), "folded");
  assert.equal(after(calculated, current), "folded");
});

test("a setup with no result stays open through a failure, and cannot be folded", () => {
  assert.equal(after(failed), "required");
  assert.equal(after(changed, toggle), "required");
});

test("a failure opens a folded setup and leaves an open one open", () => {
  assert.equal(after(calculated, current, failed), "open");
  assert.equal(after(calculated, current, toggle, failed), "open");
});

test("a changed setup opens, and cannot be folded while it differs from the result", () => {
  assert.equal(after(calculated, current, changed), "required");
  assert.equal(after(calculated, current, toggle, changed, toggle, failed), "required");
  assert.equal(after(calculated, current, toggle, changed, calculated, current), "folded");
});

test("the visitor opens and folds a setup its result still matches", () => {
  assert.equal(after(calculated, current, toggle), "open");
  assert.equal(after(calculated, current, toggle, toggle), "folded");
});

test("undoing a change leaves the setup open, ready to fold", () => {
  assert.equal(after(calculated, current, toggle, changed, current), "open");
  assert.equal(after(calculated, current, toggle, changed, current, toggle), "folded");
});
