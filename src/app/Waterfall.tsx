import { BarChart } from "echarts/charts";
import { GridComponent, TooltipComponent } from "echarts/components";
import * as echarts from "echarts/core";
import type { EChartsCoreOption } from "echarts/core";
import { LegacyGridContainLabel } from "echarts/features";
import { CanvasRenderer } from "echarts/renderers";
import { useEffect, useRef, useState } from "react";
import type React from "react";
import type { BridgeResult } from "../engine.ts";
import { saveOnce } from "./files.ts";
import { compact, roundedCompact, signedRoundedCompact } from "./format.ts";
import { axisCaption, axisFloor, chartStack, shownLabels, steps, type Box, type LabelledBar, type Step, type ValueScale } from "./small-bridges.ts";
import type { RoundedBridge } from "../summary.ts";

echarts.use([BarChart, GridComponent, TooltipComponent, LegacyGridContainLabel, CanvasRenderer]);

/** The three colour words, the caller's controls and any action of its own. */
export function Legend(props: { controls?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="legend">
      <span className="key"><i style={{ background: "var(--up)" }} /> Increase</span>
      <span className="key"><i style={{ background: "var(--down)" }} /> Decrease</span>
      <span className="key"><i style={{ background: "var(--total)" }} /> Period total</span>
      <span className="legend-controls">{props.controls}</span>
      {props.actions}
    </div>
  );
}

/** Where a waterfall's labels go. Every label is level, so neither layout has a way to turn one. */
export type LabelPlan =
  | {
      /** A bar per step across the chart, with its name below and its value above. */
      layout: "columns";
      /** Category labels, wrapped onto at most two lines and cut with "…" when even that is too long. */
      axis: string[];
      /** Value labels, every one shown with its sign. */
      values: string[];
    }
  | {
      /** A row per step down the chart, with its name at the left and its value after the bar. */
      layout: "rows";
      /** One line each, cut with "…" when too long. */
      axis: string[];
      values: string[];
      /** Room right of the longest bar for its value label. */
      valueRoom: number;
      /** The chart's height in CSS px, which grows with the steps. */
      height: number;
    };

/** The text size in the chart, and in a chart too narrow for it across its columns. */
const TEXT = 13;
const NARROW_TEXT = 12;
/** The text size in a small panel, which has a third of the room. */
const SLIM_TEXT = 10;
/** The width below which the column names take the smaller size. */
const NARROW = 640;

/** The widest a column gets, and the part of its slot left empty beside it, in percent. */
const BAR_MAX = 88;
const BAR_GAP = 34;
/** The room between a small panel's column and the value label over it. */
const LABEL_LIFT = 5;

/** The height of one row: a line of text and its bar. */
const ROW = 28;

type Measure = (text: string, fontSize: number) => number;

/** A width estimate for tests and for a browser without a canvas. */
const estimate: Measure = (text, fontSize) => text.length * fontSize * 0.6;

const SHORT_TERMS: [string, string][] = [
  ["Discontinued configurations", "Discont. configs"],
  ["New configurations", "New configs"],
  ["Sales with no units", "No units"],
];

/** Words onto lines that fit; a word too wide alone is cut when `cutWords`, and otherwise the wrap fails. */
function wrap(text: string, fits: (line: string) => boolean, cutWords = false): string[] | null {
  const lines: string[] = [];
  for (const word of text.split(" ")) {
    const joined = lines.length > 0 ? `${lines[lines.length - 1]} ${word}` : word;
    if (lines.length > 0 && fits(joined)) lines[lines.length - 1] = joined;
    else if (fits(word) || cutWords) lines.push(cut(word, fits));
    else return null;
  }
  return lines;
}

/** Cuts `text` with "…" to the longest start that fits. */
function cut(text: string, fits: (line: string) => boolean): string {
  if (fits(text)) return text;
  let end = text.length - 1;
  while (end > 1 && !fits(`${text.slice(0, end).trimEnd()}…`)) end--;
  return `${text.slice(0, end).trimEnd()}…`;
}

/**
 * Where a waterfall's labels go, decided before drawing so none overlaps another or loses its sign. Columns
 * are kept while every label fits level in a bar's slot; a chart too narrow for that draws rows instead. A
 * long attribute name is cut, and the tooltip keeps it whole.
 */
export function labelPlan(
  labels: readonly string[],
  values: readonly string[],
  widthPx: number,
  measure: Measure = estimate,
): LabelPlan {
  const valueSize = TEXT;
  const axisSize = widthPx < NARROW ? NARROW_TEXT : TEXT;
  const valueWidth = Math.max(0, ...values.map((value) => measure(value, valueSize)));
  // The value axis takes about the width of the widest value; the rest is shared by the bars.
  const slot = (widthPx - valueWidth - 20) / Math.max(labels.length, 1);

  const lineFits = (line: string) => measure(line, axisSize) <= slot - 6;
  const shorter = (label: string) =>
    SHORT_TERMS.reduce((text, [long, brief]) => text.replace(long, brief), label.replace(" (like-for-like)", ""));
  // Seven characters a line is the least a level label can say.
  if (valueWidth <= slot - 4 && lineFits("Volume.")) {
    const axis = labels.map((label) => {
      for (const candidate of [label.replace(" (like-for-like)", ""), shorter(label)]) {
        const lines = wrap(candidate, lineFits);
        if (lines && lines.length <= 2) return lines.join("\n");
      }
      const [first, ...rest] = wrap(shorter(label), lineFits, true) ?? [];
      return rest.length === 0 ? first : `${first}\n${cut(rest.join(" "), lineFits)}`;
    });
    return { layout: "columns", axis, values: [...values] };
  }
  const nameFits = (line: string) => measure(line, valueSize) <= widthPx * 0.4;
  const axis = labels.map((label) => {
    const candidate = [label.replace(" (like-for-like)", ""), shorter(label)].find(nameFits);
    return candidate ?? cut(shorter(label), nameFits);
  });
  return {
    layout: "rows",
    axis,
    values: [...values],
    valueRoom: Math.ceil(valueWidth) + 6,
    height: labels.length * ROW + 40,
  };
}

/** The page's colour and font tokens, read once by the chart. */
export interface ChartTheme {
  font: string;
  total: string;
  up: string;
  down: string;
  text: string;
  text2: string;
  text3: string;
  lineStrong: string;
  grid: string;
  bg: string;
}

/** Reads the page's colour and font tokens from the document. */
export function chartTheme(): ChartTheme {
  return {
    font: token("--font"),
    total: token("--total"),
    up: token("--up"),
    down: token("--down"),
    text: token("--text"),
    text2: token("--text-2"),
    text3: token("--text-3"),
    lineStrong: token("--line-strong"),
    grid: token("--grid"),
    bg: token("--bg"),
  };
}

/** The chart's PNG bytes at pixel ratio 2 on white, or null when it has no chart. */
export function chartPng(chart: echarts.ECharts | null): Uint8Array<ArrayBuffer> | null {
  const url = chart?.getDataURL({ type: "png", pixelRatio: 2, backgroundColor: "#ffffff" });
  return url ? Uint8Array.from(atob(url.slice(url.indexOf(",") + 1)), (c) => c.charCodeAt(0)) : null;
}

export const valueText = (bar: Step) => (bar.kind === "total" ? roundedCompact(bar.shown) : signedRoundedCompact(bar.shown));

/**
 * The whole chart for one label plan. `touch` and `selectable` are asked again each time a tooltip opens,
 * because the pointer and the click handler can change after the chart is drawn.
 */
export function bridgeOption(input: {
  bars: Step[];
  plan: LabelPlan;
  slim?: boolean;
  /** Which value labels a slim chart prints, one per bar. Absent prints them all. */
  printed?: readonly boolean[];
  scale?: ValueScale;
  /** The chart box's width in CSS px. */
  width: number;
  theme: ChartTheme;
  /** The period sales the tooltip's share is of. */
  priorSales: number;
  touch: () => boolean;
  selectable: () => boolean;
}): EChartsCoreOption {
  const { bars, plan, slim, printed, scale, width, theme, priorSales, touch, selectable } = input;
  const colors = { total: theme.total, up: theme.up, down: theme.down };
  const stack = chartStack(bars);
  const rows = !slim && plan.layout === "rows" ? plan : null;
  const categoryAxis = {
    type: "category",
    ...(rows ? { inverse: true } : {}),
    data: plan.axis,
    axisTick: { show: false },
    axisLine: { lineStyle: { color: theme.lineStrong } },
    // containLabel sizes axis labels in their own font, which does not inherit textStyle, so a long row name
    // drawn in the page font can run past the chart's left edge.
    axisLabel: slim
      ? { show: false }
      : rows
        ? { color: theme.text2, fontFamily: theme.font, fontSize: TEXT, interval: 0 }
        : { color: theme.text2, fontSize: width < NARROW ? NARROW_TEXT : TEXT, interval: 0, lineHeight: 16, rotate: 0 },
  };
  const valueAxis = {
    type: "value",
    min: scale ? scale.min : axisFloor(bars),
    ...(scale ? { max: scale.max } : {}),
    ...(rows ? { splitNumber: 3 } : {}),
    axisLabel: {
      color: theme.text3,
      fontSize: slim ? SLIM_TEXT : TEXT,
      ...(rows ? { hideOverlap: true } : {}),
      formatter: (v: number) => compact(v),
    },
    splitLine: { lineStyle: { color: theme.grid } },
  };
  return {
    animation: false,
    textStyle: { fontFamily: theme.font },
    // The value labels after the bars are series labels, which containLabel leaves out.
    grid: { left: 4, right: rows ? 8 + rows.valueRoom : 8, top: rows ? 8 : 26, bottom: 4, containLabel: true },
    tooltip: {
      trigger: "axis",
      enterable: true,
      axisPointer: { type: touch() ? "none" : "shadow" },
      backgroundColor: theme.bg,
      borderColor: theme.lineStrong,
      borderRadius: 3,
      textStyle: { color: theme.text, fontSize: 14 },
      formatter: (params: { dataIndex: number }[]) => {
        const bar = bars[params[0].dataIndex];
        const amount = bar.value.toLocaleString("en-US", { maximumFractionDigits: 0 });
        if (bar.kind === "total") return `<b>${bar.label}</b><br/>${amount}`;
        const share = ((bar.value / priorSales) * 100).toFixed(1);
        const hint = !selectable()
          ? ""
          : touch()
            ? `<br/><button type="button" class="tip-action" data-movers="${params[0].dataIndex}">Show movers</button>`
            : "<br/><i>Select for movers</i>";
        return `<b>${bar.label}</b><br/>${bar.value > 0 ? "+" : ""}${amount}<br/>${share}% of prior sales${hint}`;
      },
    },
    xAxis: rows ? valueAxis : categoryAxis,
    yAxis: rows ? categoryAxis : valueAxis,
    series: [
      {
        type: "bar",
        stack: "bridge",
        stackStrategy: stack.strategy,
        silent: true,
        itemStyle: { color: "transparent" },
        data: stack.bases,
      },
      {
        type: "bar",
        stack: "bridge",
        stackStrategy: stack.strategy,
        barMaxWidth: BAR_MAX,
        barCategoryGap: `${BAR_GAP}%`,
        cursor: selectable() ? "pointer" : "default",
        emphasis: { disabled: touch() },
        label: {
          show: true,
          position: rows ? "right" : "top",
          ...(rows ? { distance: 4 } : slim ? { distance: LABEL_LIFT } : {}),
          color: theme.text,
          fontSize: slim ? SLIM_TEXT : TEXT,
          // A small panel leaves out a label with no room of its own; its tooltip has every value.
          formatter: ({ dataIndex: i }: { dataIndex: number }) =>
            !slim ? plan.values[i] : printed && !printed[i] ? "" : valueText(bars[i]),
        },
        data: bars.map((bar, index) => ({
          value: stack.extents[index],
          itemStyle: { color: colors[bar.kind] },
        })),
      },
    ],
  };
}

/** Where `chart` has drawn `element`, in CSS px from the chart's top left corner. */
function drawnBox(element: Pick<echarts.graphic.Rect, "getBoundingRect" | "transform">): Box {
  const box = element.getBoundingRect().clone();
  if (element.transform) box.applyTransform(element.transform);
  return { left: box.x, top: box.y, right: box.x + box.width, bottom: box.y + box.height };
}

/**
 * Every bar of a slim chart and its value label, where `chart` drew them. They are read from the drawing because the
 * chart draws a loss down from zero and cuts a bar off at the end of its axis. Only a label's width is measured
 * here: the chart keeps the width it first measured, which can be a fallback font's.
 */
export function drawnBars(chart: Pick<echarts.ECharts, "getZr">, bars: Step[], measure: Measure = estimate): LabelledBar[] {
  return chart
    .getZr()
    .storage.getDisplayList(true, true)
    .flatMap((element) => {
      const label = element.getTextContent();
      return label ? [{ bar: drawnBox(element), label: drawnBox(label) }] : [];
    })
    .sort((a, b) => a.bar.left - b.bar.left)
    .map(({ bar, label }, index) => {
      const middle = (label.left + label.right) / 2;
      const half = measure(valueText(bars[index]), SLIM_TEXT) / 2;
      return { kind: bars[index].kind, bar, label: { ...label, left: middle - half, right: middle + half } };
    });
}

/** Which value labels a slim chart has room for. `chart` has to show every label, since one left out has no place to read. */
export function slimLabels(chart: Pick<echarts.ECharts, "getZr">, bars: Step[], measure: Measure = estimate): boolean[] {
  return shownLabels(drawnBars(chart, bars, measure));
}

/**
 * Text widths in `font`. A canvas outside the page misses the page's even-width digits, so a label that has
 * to clear its neighbours is measured on the canvas it is drawn on.
 */
function canvasMeasure(font: string, canvas = document.createElement("canvas")): Measure {
  const context = canvas.getContext("2d");
  if (!context) return estimate;
  return (text, fontSize) => {
    context.save();
    context.font = `${fontSize}px ${font}`;
    const { width } = context.measureText(text);
    context.restore();
    return width;
  };
}

/**
 * One bridge drawn as floating bars. The main waterfall and a small bridge in a
 * panel both draw through here, so one set of steps, colours and click plumbing
 * serves both. Without `onSelect` the chart is not clickable and its tooltip
 * says nothing about movers, which is what a panel that cannot be drilled needs.
 */
export function BridgeChart(props: {
  bars: Step[];
  /** The period sales the tooltip's share is of. */
  priorSales: number;
  /** Called with an effect key when its bar is clicked. */
  onSelect?: (effectKey: string) => void;
  /** One value axis several charts share, so their bar heights compare. */
  scale?: ValueScale;
  /** Drops the category labels and shrinks the axis text, for a chart too small to carry them. */
  slim?: boolean;
  ariaLabel: string;
  /** Hands the chart up so a caller can offer its own download. */
  onReady?: (chart: echarts.ECharts | null) => void;
}) {
  const element = useRef<HTMLDivElement>(null);
  const [redraws, setRedraws] = useState(0);
  const onSelect = useRef(props.onSelect);
  onSelect.current = props.onSelect;
  const onReady = useRef(props.onReady);
  onReady.current = props.onReady;
  const { bars, priorSales, scale, slim } = props;

  useEffect(() => {
    if (!element.current) return;
    const theme = chartTheme();
    const width = element.current.clientWidth;
    const measure = canvasMeasure(theme.font);
    const planAt = (w: number) => labelPlan(bars.map((b) => b.label), bars.map(valueText), w, measure);
    const plan = planAt(width);
    const box = element.current;
    // Rows grow with the steps; columns keep the stylesheet's height.
    box.style.height = !slim && plan.layout === "rows" ? `${plan.height}px` : "";
    const chart = echarts.init(box);
    onReady.current?.(chart);
    // A finger has no hover: a tap shows the value, and the tooltip's own button opens Movers.
    let touch = matchMedia("(pointer: coarse)").matches;
    const onPointer = (event: PointerEvent) => {
      touch = event.pointerType === "touch";
    };
    box.addEventListener("pointerdown", onPointer);

    const draw = (printed?: boolean[]) =>
      chart.setOption(
        bridgeOption({
          bars,
          plan,
          slim,
          printed,
          scale,
          width,
          theme,
          priorSales,
          touch: () => touch,
          selectable: () => Boolean(onSelect.current),
        }),
      );
    // Only the drawn chart says where its bars and labels are, so a slim one is drawn with every label and then
    // again without those that do not fit.
    const drawFitted = () => {
      draw();
      if (slim) draw(slimLabels(chart, bars, canvasMeasure(theme.font, box.querySelector("canvas") ?? undefined)));
    };
    drawFitted();
    // A fallback font has other widths, so the labels are fitted again in the page's own once it has loaded.
    if (slim && document.fonts?.status === "loading") {
      document.fonts.ready.then(() => {
        if (!chart.isDisposed()) drawFitted();
      });
    }

    const select = (index: number) => {
      const key = bars[index]?.key;
      if (key) onSelect.current?.(key);
    };
    if (onSelect.current) {
      chart.on("click", (event) => {
        if (!touch) select(event.dataIndex);
      });
    }
    const onTipAction = (event: MouseEvent) => {
      const action = (event.target as Element).closest?.("[data-movers]");
      if (action) select(Number(action.getAttribute("data-movers")));
    };
    box.addEventListener("click", onTipAction);

    // A tooltip opened by touch has no mouse leaving to close it, and a swipe across the chart opens none.
    const hideTip = () => {
      chart.dispatchAction({ type: "hideTip" });
      chart.dispatchAction({ type: "downplay" });
    };
    let start: { x: number; y: number } | null = null;
    let swiped = false;
    const onTouchStart = (event: TouchEvent) => {
      start = { x: event.touches[0].clientX, y: event.touches[0].clientY };
      swiped = false;
    };
    const onTouchMove = (event: TouchEvent) => {
      const t = event.touches[0];
      if (start && Math.hypot(t.clientX - start.x, t.clientY - start.y) > 10) swiped = true;
    };
    const onTouchEnd = () => {
      if (swiped) setTimeout(hideTip, 0);
    };
    const tapElsewhere = (event: TouchEvent) => {
      if (!box.contains(event.target as Node)) hideTip();
    };
    box.addEventListener("touchstart", onTouchStart, { passive: true });
    box.addEventListener("touchmove", onTouchMove, { passive: true });
    box.addEventListener("touchend", onTouchEnd);
    document.addEventListener("touchstart", tapElsewhere, { passive: true });

    // A new width can need a new label plan, which this effect draws again; otherwise the chart only resizes.
    const drawn = JSON.stringify([plan, width < NARROW]);
    const observer = new ResizeObserver(() => {
      const now = box.clientWidth;
      if (!slim && JSON.stringify([planAt(now), now < NARROW]) !== drawn) setRedraws((n) => n + 1);
      else {
        chart.resize();
        if (slim) drawFitted();
      }
    });
    observer.observe(element.current);
    return () => {
      box.removeEventListener("pointerdown", onPointer);
      box.removeEventListener("click", onTipAction);
      box.removeEventListener("touchstart", onTouchStart);
      box.removeEventListener("touchmove", onTouchMove);
      box.removeEventListener("touchend", onTouchEnd);
      document.removeEventListener("touchstart", tapElsewhere);
      onReady.current?.(null);
      observer.disconnect();
      chart.dispose();
    };
  }, [bars, priorSales, scale, slim, redraws]);

  return <div ref={element} className="chart" role="img" aria-label={props.ariaLabel} />;
}

export function Waterfall(props: {
  result: BridgeResult;
  priorLabel: string;
  currentLabel: string;
  /** The amounts the table beside the chart prints, so a label quotes the same figures. Absent keeps the exact values. */
  shown?: RoundedBridge;
  /** Called with an effect key when its bar is clicked. A chart without it is not clickable. */
  onSelect?: (effectKey: string) => void;
  footer?: React.ReactNode;
  /** Extra controls shown beside the legend. */
  controls?: React.ReactNode;
  /** The chart's accessible name. The main bridge keeps the sentence it has always used. */
  ariaLabel?: string;
  /** Draws the grid below the main bridge on the downloaded picture. Absent or null keeps the main bridge alone. */
  below?: () => Promise<HTMLCanvasElement | null>;
}) {
  const chartRef = useRef<echarts.ECharts>(null);
  const bars = steps(props.result, props.priorLabel, props.currentLabel, props.shown);
  const caption = axisCaption(bars);

  return (
    <figure className="waterfall">
      <Legend
        controls={props.controls}
        actions={
          <button
            className="quiet"
            onClick={() =>
              saveOnce(
                `bridge-${props.priorLabel}-to-${props.currentLabel}.png`,
                async () => {
                  const main = chartPng(chartRef.current);
                  if (!main) return null;
                  const extra = (await props.below?.()) ?? null;
                  if (!extra) return main;
                  const top = await createImageBitmap(new Blob([main.buffer as ArrayBuffer], { type: "image/png" }));
                  const canvas = document.createElement("canvas");
                  canvas.width = Math.max(top.width, extra.width);
                  canvas.height = top.height + extra.height;
                  const context = canvas.getContext("2d");
                  if (!context) return main;
                  context.fillStyle = "#ffffff";
                  context.fillRect(0, 0, canvas.width, canvas.height);
                  context.drawImage(top, 0, 0);
                  context.drawImage(extra, 0, top.height);
                  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
                  if (!blob) return main;
                  return new Uint8Array(await blob.arrayBuffer());
                },
                "image/png",
              )
            }
          >
            Download PNG
          </button>
        }
      />
      <BridgeChart
        bars={bars}
        priorSales={props.result.priorSales}
        onSelect={props.onSelect}
        ariaLabel={props.ariaLabel ?? "Waterfall chart of the sales bridge. The same numbers are in the table beside it."}
        onReady={(chart) => {
          chartRef.current = chart;
        }}
      />
      {caption && <figcaption>{caption}</figcaption>}
      {props.footer}
    </figure>
  );
}

function token(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}
