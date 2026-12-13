import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import * as echarts from "echarts/core";
import { SVGRenderer } from "echarts/renderers";
import { transformSync } from "esbuild";
import { signedWhole } from "../src/app/format.ts";
import { sharedScale, steps, type Box, type Step, type ValueScale } from "../src/app/small-bridges.ts";
import type { LabelPlan } from "../src/app/Waterfall.tsx";
import { roundEffects } from "../src/summary.ts";

// The label plan and the chart option live in Waterfall.tsx, which this runner
// cannot load by itself, so a load hook transforms it the way
// test/results-hint.test.ts does.

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith(".tsx")) {
      const source = readFileSync(new URL(url), "utf8");
      const { code } = transformSync(source, { loader: "tsx", format: "esm", jsx: "automatic" });
      return { format: "module", source: code, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const { bridgeOption, drawnBars, labelPlan, slimLabels, valueText } = await import("../src/app/Waterfall.tsx");

const LABELS = [
  "2025",
  "Volume",
  "Mix: Model",
  "Mix: Finish",
  "Mix: Color",
  "Mix: Material",
  "Price (like-for-like)",
  "New configurations",
  "Discontinued configurations",
  "2026",
];
const VALUES = ["57.9M", "+4.8M", "+1.1M", "+823.7K", "+2.2M", "-93.7K", "+1M", "+3.5M", "-961.6K", "70.4M"];
const PRIOR = 57_940_000;

/** The bars of a bridge whose first and last labels are its periods and the rest its effects. */
function bridge(labels: string[], prior: number, amounts: number[]): Step[] {
  const effects = labels.slice(1, -1).map((label, i) => ({ key: `k${i}`, label, value: amounts[i] }));
  const current = prior + amounts.reduce((sum, value) => sum + value, 0);
  return steps({ priorSales: prior, currentSales: current, effects, coverage: [], cellsTable: "" }, labels[0], labels.at(-1)!);
}

/** Bars whose value labels read as VALUES. */
function tenSteps(): Step[] {
  return bridge(LABELS, PRIOR, [4_812_000, 1_093_000, 823_700, 2_215_000, -93_700, 1_004_000, 3_540_000, -961_600]);
}

const THEME = {
  font: "Sans",
  total: "#111",
  up: "#222",
  down: "#333",
  text: "#444",
  text2: "#555",
  text3: "#666",
  lineStrong: "#777",
  grid: "#888",
  bg: "#999",
};

/** The option as plain data, so a test can reach into it. */
function draw(bars: Step[], plan: LabelPlan, width: number, slim = false): Record<string, any> {
  return bridgeOption({
    bars,
    plan,
    slim,
    width,
    theme: THEME,
    priorSales: PRIOR,
    touch: () => false,
    selectable: () => !slim,
  });
}

function option(width: number, slim = false): Record<string, any> {
  return draw(tenSteps(), labelPlan(LABELS, VALUES, width), width, slim);
}

/** The path of every `rotate` key anywhere in an option, whatever its angle. */
function rotations(value: unknown, path = "option"): string[] {
  if (Array.isArray(value)) return value.flatMap((item, i) => rotations(item, `${path}[${i}]`));
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, item]) =>
    key === "rotate" ? [`${path}.${key}`] : rotations(item, `${path}.${key}`),
  );
}

/** Width at the 13 px the row names and value labels are drawn in, as labelPlan estimates it. */
const at13 = (text: string) => text.length * 13 * 0.6;

// Recorded from the chart with 13 px labels. This runner estimates the width of a label, wider than the
// page measures it, so it needs 760 px to name every step in full where the page needs about 640.
const WIDE = [770, 900];
const WIDE_PLAN = {
  layout: "columns",
  axis: ["2025", "Volume", "Mix:\nModel", "Mix:\nFinish", "Mix:\nColor", "Mix:\nMaterial", "Price", "New\nconfigs", "Discont.\nconfigs", "2026"],
  values: VALUES,
};
const WIDE_OPTION =
  '{"animation":false,"textStyle":{"fontFamily":"Sans"},"grid":{"left":4,"right":8,"top":26,"bottom":4,"containLabel":true},"tooltip":{"trigger":"axis","enterable":true,"axisPointer":{"type":"shadow"},"backgroundColor":"#999","borderColor":"#777","borderRadius":3,"textStyle":{"color":"#444","fontSize":14}},"xAxis":{"type":"category","data":["2025","Volume","Mix:\\nModel","Mix:\\nFinish","Mix:\\nColor","Mix:\\nMaterial","Price","New\\nconfigs","Discont.\\nconfigs","2026"],"axisTick":{"show":false},"axisLine":{"lineStyle":{"color":"#777"}},"axisLabel":{"color":"#555","fontSize":13,"interval":0,"lineHeight":16,"rotate":0}},"yAxis":{"type":"value","min":40000000,"axisLabel":{"color":"#666","fontSize":13},"splitLine":{"lineStyle":{"color":"#888"}}},"series":[{"type":"bar","stack":"bridge","stackStrategy":"all","silent":true,"itemStyle":{"color":"transparent"},"data":[0,57940000,62752000,63845000,64668700,66790000,66790000,67794000,70372400,0]},{"type":"bar","stack":"bridge","stackStrategy":"all","barMaxWidth":88,"barCategoryGap":"34%","cursor":"pointer","emphasis":{"disabled":false},"label":{"show":true,"position":"top","color":"#444","fontSize":13},"data":[{"value":57940000,"itemStyle":{"color":"#111"}},{"value":4812000,"itemStyle":{"color":"#222"}},{"value":1093000,"itemStyle":{"color":"#222"}},{"value":823700,"itemStyle":{"color":"#222"}},{"value":2215000,"itemStyle":{"color":"#222"}},{"value":93700,"itemStyle":{"color":"#333"}},{"value":1004000,"itemStyle":{"color":"#222"}},{"value":3540000,"itemStyle":{"color":"#222"}},{"value":961600,"itemStyle":{"color":"#333"}},{"value":70372400,"itemStyle":{"color":"#111"}}]}]}';
const SLIM_OPTION =
  '{"animation":false,"textStyle":{"fontFamily":"Sans"},"grid":{"left":4,"right":8,"top":26,"bottom":4,"containLabel":true},"tooltip":{"trigger":"axis","enterable":true,"axisPointer":{"type":"shadow"},"backgroundColor":"#999","borderColor":"#777","borderRadius":3,"textStyle":{"color":"#444","fontSize":14}},"xAxis":{"type":"category","data":["2025","Volume","Mix:\\nModel","Mix:\\nFinish","Mix:\\nColor","Mix:\\nMaterial","Price","New\\nconfigs","Discont.\\nconfigs","2026"],"axisTick":{"show":false},"axisLine":{"lineStyle":{"color":"#777"}},"axisLabel":{"show":false}},"yAxis":{"type":"value","min":40000000,"axisLabel":{"color":"#666","fontSize":10},"splitLine":{"lineStyle":{"color":"#888"}}},"series":[{"type":"bar","stack":"bridge","stackStrategy":"all","silent":true,"itemStyle":{"color":"transparent"},"data":[0,57940000,62752000,63845000,64668700,66790000,66790000,67794000,70372400,0]},{"type":"bar","stack":"bridge","stackStrategy":"all","barMaxWidth":88,"barCategoryGap":"34%","cursor":"default","emphasis":{"disabled":false},"label":{"show":true,"position":"top","distance":5,"color":"#444","fontSize":10},"data":[{"value":57940000,"itemStyle":{"color":"#111"}},{"value":4812000,"itemStyle":{"color":"#222"}},{"value":1093000,"itemStyle":{"color":"#222"}},{"value":823700,"itemStyle":{"color":"#222"}},{"value":2215000,"itemStyle":{"color":"#222"}},{"value":93700,"itemStyle":{"color":"#333"}},{"value":1004000,"itemStyle":{"color":"#222"}},{"value":3540000,"itemStyle":{"color":"#222"}},{"value":961600,"itemStyle":{"color":"#333"}},{"value":70372400,"itemStyle":{"color":"#111"}}]}]}';

test("a desktop-width bridge keeps the label plan it had", () => {
  for (const width of WIDE) assert.deepEqual(labelPlan(LABELS, VALUES, width), WIDE_PLAN, `at ${width} px`);
});

test("a desktop-width bridge draws the chart it drew", () => {
  for (const width of WIDE) assert.equal(JSON.stringify(option(width)), WIDE_OPTION, `at ${width} px`);
  assert.equal(JSON.stringify(option(770, true)), SLIM_OPTION);
});

test("a desktop-width bridge keeps its value labels and tooltips", () => {
  const drawn = option(770);
  const labels = tenSteps().map((_, dataIndex) => drawn.series[1].label.formatter({ dataIndex }));
  assert.deepEqual(labels, VALUES);
  assert.equal(drawn.tooltip.formatter([{ dataIndex: 0 }]), "<b>2025</b><br/>57,940,000");
  assert.equal(
    drawn.tooltip.formatter([{ dataIndex: 1 }]),
    "<b>Volume</b><br/>+4,812,000<br/>8.3% of prior sales<br/><i>Select for movers</i>",
  );
  assert.equal(drawn.yAxis.axisLabel.formatter(40_000_000), "40M");
});

// 343 px is the main chart at 375x667 and 358 px at 390x844.
const PHONES = [343, 358];

const SAMPLE_LABELS = [
  "2025",
  "Volume",
  "Mix: Region",
  "Mix: Channel",
  "Mix: Tier",
  "Price (like-for-like)",
  "New configurations",
  "Discontinued configurations",
  "Sales with no units",
  "2026",
];
const SAMPLE = bridge(SAMPLE_LABELS, 1_284_500, [96_300, -12_450, 30_100, 4_780, 58_200, -41_930, -2_100, 0]);

for (const [name, bars] of [
  ["ten-step bridge", tenSteps()],
  ["sample-like bridge", SAMPLE],
] as const) {
  test(`a ${name} on a phone draws a level row per step`, () => {
    const labels = bars.map((bar) => bar.label);
    const values = bars.map(valueText);
    for (const width of PHONES) {
      const plan = labelPlan(labels, values, width);
      assert.equal(plan.layout, "rows", `at ${width} px`);
      if (plan.layout !== "rows") continue;
      assert.deepEqual(plan.values, values, `at ${width} px`);
      assert.equal(plan.axis.length, labels.length);
      for (const row of plan.axis) {
        assert.ok(!row.includes("\n"), `"${row}" is on more than one line at ${width} px`);
        assert.ok(at13(row) <= width * 0.4, `"${row}" is wider than 40% of ${width} px`);
      }
      assert.equal(plan.axis[labels.indexOf("Price (like-for-like)")], "Price");
      assert.equal(plan.axis[labels.indexOf("Discontinued configurations")], "Discont. configs");
      const widest = Math.max(...values.map(at13));
      assert.ok(plan.valueRoom >= widest + 4, `value room ${plan.valueRoom} px is short of ${widest} px at ${width} px`);
      assert.equal(plan.height, labels.length * 28 + 40);

      const drawn = draw(bars, plan, width);
      assert.deepEqual(rotations(drawn), [], `at ${width} px`);
      assert.equal(drawn.yAxis.type, "category");
      assert.equal(drawn.yAxis.inverse, true);
      assert.deepEqual(drawn.yAxis.data, plan.axis);
      assert.equal(drawn.yAxis.axisLabel.fontFamily, THEME.font, "row names are sized in the font they are drawn in");
      assert.equal(drawn.xAxis.type, "value");
      assert.equal(drawn.grid.right, 8 + plan.valueRoom);
      assert.equal(drawn.series[1].label.position, "right");
      assert.deepEqual(
        bars.map((_, dataIndex) => drawn.series[1].label.formatter({ dataIndex })),
        values,
      );
    }
  });
}

test("a phone's rows keep the desktop chart's axis floor, bar extents and tooltips", () => {
  const rows = option(343);
  const columns = option(770);
  assert.equal(rows.xAxis.min, columns.yAxis.min);
  assert.deepEqual(rows.series[0], columns.series[0]);
  assert.deepEqual(
    rows.series[1].data.map((bar: { value: number }) => bar.value),
    columns.series[1].data.map((bar: { value: number }) => bar.value),
  );
  for (let dataIndex = 0; dataIndex < LABELS.length; dataIndex++) {
    assert.equal(rows.tooltip.formatter([{ dataIndex }]), columns.tooltip.formatter([{ dataIndex }]));
  }
});

test("a scaled bridge on a phone keeps its shared scale", () => {
  const bars = tenSteps();
  const plan = labelPlan(LABELS, VALUES, 343);
  const drawn = bridgeOption({
    bars,
    plan,
    scale: { min: 30_000_000, max: 90_000_000 },
    width: 343,
    theme: THEME,
    priorSales: PRIOR,
    touch: () => false,
    selectable: () => true,
  }) as Record<string, any>;
  assert.equal(drawn.xAxis.min, 30_000_000);
  assert.equal(drawn.xAxis.max, 90_000_000);
});

test("a small panel draws columns whatever its plan", () => {
  const bars = tenSteps();
  const rows = labelPlan(LABELS, VALUES, 230);
  assert.equal(rows.layout, "rows");
  const columns: LabelPlan = { layout: "columns", axis: rows.axis, values: rows.values };
  assert.equal(JSON.stringify(draw(bars, rows, 230, true)), JSON.stringify(draw(bars, columns, 230, true)));
  assert.equal(draw(bars, rows, 230, true).xAxis.type, "category");
});

echarts.use([SVGRenderer]);

/** The room between two boxes, side by side or one above the other. Negative when they overlap. */
const room = (a: Box, b: Box) => Math.max(b.left - a.right, a.left - b.right, b.top - a.bottom, a.top - b.bottom);

/** A small bridge as a panel first draws it, with every label, and the way to draw it again with only some. */
function panelChart(bars: Step[], width: number, scale?: ValueScale) {
  const chart = echarts.init(null, null, { renderer: "svg", ssr: true, width, height: 150 });
  const plan = labelPlan(bars.map((bar) => bar.label), bars.map(valueText), width);
  const input = { bars, plan, slim: true, scale, width, theme: THEME, priorSales: PRIOR, touch: () => false, selectable: () => false };
  const draw = (printed?: boolean[]) => chart.setOption(bridgeOption({ ...input, printed }));
  draw();
  return { chart, draw };
}

/** The boxes of a drawn chart's bars and of its printed labels, read back from the drawing. */
function drawnBoxes(chart: echarts.ECharts) {
  const svg = chart.renderToSVGString();
  const columns: Box[] = [...svg.matchAll(/<path d="M([-\d.]+) ([-\d.]+)l([-\d.]+) 0l0 ([-\d.]+)[^>]*fill="#(?:111|222|333)"/g)].map(
    ([, ...numbers]) => {
      const [x, y, across, up] = numbers.map(Number);
      return { left: x, top: Math.min(y, y + up), right: x + across, bottom: Math.max(y, y + up) };
    },
  );
  const labels = [...svg.matchAll(/y="([-\d.]+)" transform="translate\(([-\d.]+) ([-\d.]+)\)" fill="#444">([^<]*)</g)].map(
    ([, lift, x, foot, text]) => {
      const middle = Number(x);
      const height = Number(foot) + Number(lift);
      const half = (text.length * 10 * 0.6) / 2;
      const own = columns.findIndex((box) => Math.abs((box.left + box.right) / 2 - middle) < 0.5);
      return { text, own, left: middle - half, top: height - 5, right: middle + half, bottom: height + 5 };
    },
  );
  return { columns, labels };
}

/** A small bridge as a panel ends up drawing it. */
function smallBridge(bars: Step[], width: number, scale?: ValueScale) {
  const { chart, draw } = panelChart(bars, width, scale);
  draw(slimLabels(chart, bars));
  const drawn = drawnBoxes(chart);
  chart.dispose();
  return drawn;
}

/**
 * Both totals are printed, and no printed label comes within 4 px of another or an effect's of another bar. The
 * drawing rounds its numbers to a tenth, so 4 px of room can read as 3.9.
 */
function assertLabelsFit(bars: Step[], { columns, labels }: ReturnType<typeof drawnBoxes>, at: string) {
  assert.equal(columns.length, bars.length, `${at}: a bar is missing`);
  assert.equal(labels[0].own, 0, `${at}: the prior total has no label`);
  assert.equal(labels.at(-1)!.own, bars.length - 1, `${at}: the current total has no label`);
  labels.forEach((label, i) => {
    assert.equal(label.text, valueText(bars[label.own]), `${at}: a label has another bar's value`);
    for (const next of labels.slice(i + 1)) {
      assert.ok(room(label, next) >= 3.9, `${at}: ${label.text} and ${next.text} are ${room(label, next).toFixed(1)} px apart`);
    }
    if (bars[label.own].kind === "total") return;
    columns.forEach((box, k) => {
      if (k !== label.own) assert.ok(room(label, box) >= 3.9, `${at}: ${label.text} is ${room(label, box).toFixed(1)} px from bar ${k + 1}`);
    });
  });
}

test("a small bridge prints both totals, and an effect only where it clears every other label and bar by 4 px", () => {
  const bridges = { "ten steps": tenSteps(), "sample-like": SAMPLE };
  // About the widths a small panel gets on a page from 360 to 1440 px, and a wide one that has room for more.
  for (const [name, bars] of Object.entries(bridges)) {
    const counts = [308, 323, 333, 358, 700].map((width) => {
      const drawn = smallBridge(bars, width);
      assertLabelsFit(bars, drawn, `${name} at ${width} px`);
      return drawn.labels.length;
    });
    assert.ok(counts[0] > 2, `${name}: a panel of 308 px prints no effect at all`);
    assert.ok(counts[0] < bars.length, `${name}: every label fits 308 px, so this bridge checks nothing`);
    assert.ok(counts.at(-1)! > counts[0], `${name}: a wider chart prints no more labels`);
  }
});

/** Bridges with a loss, a total of zero, or both. */
const LOSSES = {
  "nine effects of which one moved": [-200_000, [10_000, 0, 0, 0, 0, 0, 0, 0, 0]],
  "one effect": [-200_000, [10_000]],
  "no effect": [-200_000, []],
  "loss to profit": [-50_000, [30_000, -20_000, 90_000]],
  "profit to loss": [50_000, [-30_000, 20_000, -90_000]],
  "up and down below zero": [-200_000, [10_000, -30_000, 5_000, -4_000, 12_000, -9_000]],
  "from zero": [0, [10_000, -15_000]],
  "to zero": [-10_000, [-5_000, 15_000]],
} satisfies Record<string, [number, number[]]>;

/** Every bridge of LOSSES on its own axis and on the one a grid shares, at a phone's panel width and at a wide one. */
function* lossPanels() {
  for (const [name, [prior, amounts]] of Object.entries(LOSSES)) {
    const bars = bridge(["2025", ...amounts.map((_, i) => `Effect ${i + 1}`), "2026"], prior, amounts);
    for (const [axis, scale] of Object.entries({ own: undefined, shared: sharedScale([bars]) })) {
      for (const width of [308, 700]) yield { at: `${name}, ${axis} axis, ${width} px`, bars, scale, width };
    }
  }
}

test("a small bridge with a loss prints both totals and no label within 4 px of another or of another bar", () => {
  for (const { at, bars, scale, width } of lossPanels()) assertLabelsFit(bars, smallBridge(bars, width, scale), at);
});

test("the boxes a small bridge's labels are fitted by are the ones the chart drew", (t) => {
  for (const { at, bars, scale, width } of lossPanels()) {
    const { chart } = panelChart(bars, width, scale);
    t.after(() => chart.dispose());
    const fitted = drawnBars(chart, bars);
    const { columns, labels } = drawnBoxes(chart);
    assert.deepEqual([columns.length, labels.length], [bars.length, bars.length], `${at}: a bar or a label is missing`);
    const near = (what: string, box: Box, drawn: Box) => {
      for (const side of ["left", "top", "right", "bottom"] as const) {
        assert.ok(Math.abs(box[side] - drawn[side]) <= 0.2, `${at}: ${what} is fitted at ${side} ${box[side].toFixed(1)} and drawn at ${drawn[side].toFixed(1)}`);
      }
    };
    fitted.forEach(({ bar, label }, i) => {
      near(`bar ${i + 1}`, bar, columns[i]);
      near(`the label of bar ${i + 1}`, label, labels[i]);
    });
  }
});

test("a long bridge on a phone grows a row per step and turns no label", () => {
  const labels = ["2025", ...Array.from({ length: 23 }, (_, i) => `Mix: Group ${i + 1}`), "2026"];
  const bars = bridge(labels, 4_000_000, Array.from({ length: 23 }, (_, i) => (i % 3 === 0 ? -1 : 1) * (12_000 + i * 1_700)));
  const plan = labelPlan(labels, bars.map(valueText), 343);
  assert.equal(plan.layout, "rows");
  if (plan.layout !== "rows") return;
  assert.equal(plan.height, 25 * 28 + 40);
  assert.deepEqual(rotations(draw(bars, plan, 343)), []);
});

test("a chart label prints the table's reconciled amount, and the bars keep their exact amounts", () => {
  const effects = [
    { key: "volume", label: "Volume", value: 0.4 },
    { key: "price", label: "Price (like-for-like)", value: 0.4 },
  ];
  const result = { priorSales: 100, currentSales: 100 + 0.4 + 0.4, effects, coverage: [], cellsTable: "" };
  const shown = roundEffects(result.priorSales, result.currentSales, effects);
  assert.deepEqual(shown.values, [1, 0], "the table no longer shows +1 and 0");
  const bars = steps(result, "2025", "2026", shown);
  const plan = labelPlan(bars.map((bar) => bar.label), bars.map(valueText), 700);
  const labels = (drawn: Record<string, any>) => bars.map((_, dataIndex) => drawn.series[1].label.formatter({ dataIndex }));

  assert.deepEqual(labels(draw(bars, plan, 700)), ["100", "+1", "0", "101"]);
  assert.deepEqual(labels(draw(bars, plan, 700, true)), ["100", "+1", "0", "101"]);
  assert.deepEqual(labels(draw(bars, plan, 700)).slice(1, -1), shown.values.map(signedWhole));
  // The bar geometry keeps the exact amounts, so a bar still covers the change it drew before.
  assert.deepEqual(bars.map((bar) => bar.value), [100, 0.4, 0.4, result.currentSales]);
  assert.deepEqual(bars.map((bar) => [bar.low, bar.high]), [[0, 100], [100, 100.4], [100.4, result.currentSales], [0, result.currentSales]]);
});
