import type { RoundedBridge } from "../summary.ts";
import { whole } from "./format.ts";

/** Compare whole amounts from the table. Combine attributes and the two parts of price
 * so the explanation stays the same when the reader changes the chart's mix setting. */
export function bridgeStory(
  measure: "Sales" | "Margin",
  effects: readonly { key: string; label: string }[],
  shown: RoundedBridge,
) {
  const delta = shown.current - shown.prior;
  const headline = delta === 0
    ? `${measure} held steady at ${whole(shown.current)}`
    : `${measure} ${delta > 0 ? "rose" : "fell"} by ${whole(Math.abs(delta))}`;

  const totals = new Map<string, number>();
  effects.forEach(({ key, label }, i) => {
    const name = key.startsWith("mix_") ? "Product mix" : key.startsWith("price") ? "Like-for-like price" : label;
    totals.set(name, (totals.get(name) ?? 0) + shown.values[i]);
  });
  const ranked = [...totals].filter(([, value]) => value !== 0).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
  const leading = ranked.find(([, value]) => delta === 0 || Math.sign(value) === Math.sign(delta));
  if (!leading) return { headline, detail: "" };
  const offset = ranked.find(([, value]) => Math.sign(value) !== Math.sign(leading[1]));
  const describe = ([name, value]: [string, number]) =>
    `${name} ${value > 0 ? "added" : "subtracted"} ${whole(Math.abs(value))}.`;
  const second = offset ?? ranked[1];
  return { headline, detail: second ? `${describe(leading)} ${describe(second)}` : describe(leading) };
}
