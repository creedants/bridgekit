import { commentary } from "../commentary.ts";
import { coverageLabel, effectColumns, measureName, tieRank, type AccountGroup, type BridgeConfig, type BridgeResult, type PriceBucket } from "../engine.ts";
import { roundBridge, roundEffects } from "../summary.ts";
import type { Setup } from "./setup.ts";
import { matchedPercent, percent, shareOfPrior, signedPercent, signedWhole, whole } from "./format.ts";

const markup = (value: unknown) =>
  String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

/** The report is a standalone file, so it carries the tool's colours, keyed by tokens.css role name. */
export const INK = { text: "#10273a", "text-2": "#425968", "text-3": "#566b79", grid: "#dde5e4" } as const;

/** Shared measure-specific labels for Movers and the report. */
const SALES = {
  bridgeTitle: "Sales bridge",
  ofPrior: "% of prior sales",
  prior: "Prior sales",
  current: "Current sales",
  matchedHeading: "How current sales were matched",
  matchedShare: "Share of matched sales",
  priceEffect: "Price",
  priorPrice: "Prior price",
  currentPrice: "Current price",
  priceChange: "Price change",
  priceEffectHead: "Price effect",
  averageChange: "Average price change",
  bandsChange: "Change in average price",
  bandsHeading: "How widely price moved",
  bandsNote: "This shows how widely a price change landed, which the single price number in the bridge cannot.",
  realizedNote: "Realized change is the like-for-like price effect over what this period’s volume would have cost at prior prices.",
  hintUnits: "Prices exclude sales with no units.",
  hintChange: "Price change is the change in average price and includes mix inside the row.",
  exactNote: "of current sales with units",
  whichCount: "Which sales count?",
  sharesNote: "Shares are of current sales on rows with units.",
  priceUp: "Sales with a price increase",
  priceFlat: "Sales with no change",
  priceDown: "Sales with a price decrease",
  matched: "Matched sales",
  againstPlan: "Against plan is the sales above or below what the planned increase would have delivered.",
  largestGroups: "Largest 200 groups by matched sales.",
  measure: "Sales",
  compared: "Sales compared",
  ofCompared: "of sales compared",
  lowMatch: (share: number) =>
    `Only ${matchedPercent(share)} of current sales matched an exact prior configuration. Consider fewer attributes, or check the Unmatched tab.`,
  volumeNote: "Volume: The change in units at the overall prior average price.",
  mixNote: "Mix: The change in units valued at how much more expensive or cheaper the group is than the group above it.",
} as const;
const MARGIN = {
  bridgeTitle: "Margin bridge",
  ofPrior: "% of prior margin",
  prior: "Prior margin",
  current: "Current margin",
  matchedHeading: "How current margin was matched",
  matchedShare: "Share of matched margin",
  priceEffect: "Price and unit cost",
  priorPrice: "Prior unit margin",
  currentPrice: "Current unit margin",
  priceChange: "Unit margin change",
  priceEffectHead: "Price and unit cost",
  averageChange: "Average unit margin change",
  bandsChange: "Change in average unit margin",
  bandsHeading: "How widely unit margin moved",
  bandsNote: "This shows how widely a unit margin change landed, which the combined Price and Unit cost steps in the bridge cannot.",
  realizedNote: "Realized change is the like-for-like unit margin effect over what this period's volume would have earned at prior unit margins.",
  hintUnits: "Unit margins exclude sales with no units.",
  hintChange: "Unit margin change is the change in average unit margin and includes mix inside the row.",
  exactNote: "of current margin with units",
  whichCount: "Which margin counts?",
  sharesNote: "Shares are of current margin on rows with units.",
  priceUp: "Margin with a unit margin increase",
  priceFlat: "Margin with no change",
  priceDown: "Margin with a unit margin decrease",
  matched: "Matched margin",
  againstPlan: "Against plan is the margin above or below what the planned increase would have delivered.",
  largestGroups: "Largest 200 groups by matched margin.",
  measure: "Margin",
  compared: "Margin compared",
  ofCompared: "of margin compared",
  lowMatch: (share: number) =>
    `Only ${matchedPercent(share)} of current margin matched an exact prior configuration. Consider fewer attributes, or check the Unmatched tab.`,
  volumeNote: "Volume: The change in units at the overall prior average unit margin.",
  mixNote: "Mix: The change in units valued at how much higher or lower the group's unit margin is than the group above it.",
} as const;
export interface Terms {
  bridgeTitle: string;
  ofPrior: string;
  prior: string;
  current: string;
  matchedHeading: string;
  matchedShare: string;
  priceEffect: string;
  priorPrice: string;
  currentPrice: string;
  priceChange: string;
  priceEffectHead: string;
  averageChange: string;
  bandsChange: string;
  bandsHeading: string;
  bandsNote: string;
  realizedNote: string;
  hintUnits: string;
  hintChange: string;
  exactNote: string;
  whichCount: string;
  sharesNote: string;
  priceUp: string;
  priceFlat: string;
  priceDown: string;
  matched: string;
  againstPlan: string;
  largestGroups: string;
  measure: string;
  compared: string;
  ofCompared: string;
  lowMatch: (share: number) => string;
  volumeNote: string;
  mixNote: string;
}
const TERMS = { SALES, MARGIN } satisfies Record<string, Terms>;

/** The report and Movers wording for this bridge: sales wording, or margin wording with a cost column. */
export function terms(config: BridgeConfig): Terms {
  return config.costColumn ? TERMS.MARGIN : TERMS.SALES;
}

/** One Movers effect column: the key the table sorts by, its short head, and how a row's value is read. */
export interface MoverEffect {
  /** The effect key the table sorts by. */
  key: string;
  head: (t: Terms) => string;
  value: (row: Record<string, unknown>, levelCount: number) => number;
}

/** The Movers effect columns, in display order. */
export const MOVER_EFFECTS: readonly MoverEffect[] = [
  { key: "price", head: (t) => t.priceEffect, value: (row) => Number(row.price) },
  { key: "volume", head: () => "Volume", value: (row) => Number(row.volume) },
  {
    key: "mix",
    head: () => "Mix",
    value: (row, levelCount) => {
      let mix = 0;
      for (let i = 1; i <= levelCount; i += 1) mix += Number(row[`mix_${i}`] ?? 0);
      return mix;
    },
  },
  { key: "new_config", head: () => "New config.", value: (row) => Number(row.new_config) },
  { key: "discontinued", head: () => "Discontinued", value: (row) => Number(row.discontinued) },
  { key: "no_units", head: () => "No units", value: (row) => Number(row.no_units) },
];

/** The Movers columns after the grouping columns, in margin wording when the bridge is on margin. */
export function moverHeader(config: BridgeConfig): string[] {
  const t = terms(config);
  return [
    t.prior, t.current, "Change", ...MOVER_EFFECTS.map((effect) => effect.head(t)), t.priorPrice, t.currentPrice, t.priceChange,
  ];
}

/** One movers row's whole figures, rounded once so its parts add up to its Change. */
export interface WholeMoversRow {
  prior: number;
  current: number;
  /** The shown current minus the shown prior. */
  change: number;
  /** One whole value per effect, in Movers column order: price, volume, mix, new config, discontinued, no units. Mix is the sum of mix_1 to mix_<levelCount>. */
  parts: number[];
}

/**
 * Rounds a movers row with the bridge rule, so its shown parts add up exactly to
 * its shown Change and Change is the shown current minus the shown prior.
 */
export function wholeMoversRow(row: Record<string, unknown>, levelCount: number): WholeMoversRow {
  const prior = Number(row.s0) + Number(row.z0);
  const current = Number(row.s1) + Number(row.z1);
  const shown = roundBridge(
    prior,
    current,
    MOVER_EFFECTS.map((effect) => effect.value(row, levelCount)),
    1,
    MOVER_EFFECTS.map((effect) => tieRank(effect.key)),
  );
  return { prior: shown.prior, current: shown.current, change: shown.current - shown.prior, parts: shown.values };
}

/** The Trend tab columns, in order, so whether a margin bridge's Unit cost column appears is decided here rather than in the JSX. */
export function trendHeader(config: BridgeConfig): { label: string; num: boolean }[] {
  const unitCost = effectColumns(config).find((column) => column.key === "cost_rate")?.label;
  return [
    { label: "Periods", num: false },
    { label: "Change", num: true },
    { label: "Price", num: true },
    ...(config.costColumn && unitCost ? [{ label: unitCost, num: true }] : []),
    { label: "Price, % of prior", num: true },
    { label: "Price effect", num: false },
    { label: "Volume", num: true },
    { label: "Mix", num: true },
    { label: "New and discontinued", num: true },
    { label: "No units", num: true },
  ];
}
/** A table cell that begins with a formula character takes a leading apostrophe, as the CSV export does. */
const cell = (value: unknown) => {
  const text = String(value);
  return markup(/^[=+\-@\t\r]/.test(text) ? `'${text}` : text);
};

const safeAttributeName = (level: BridgeConfig["levels"][number], index: number) =>
  level.columns.join(" + ") || `Attribute ${index + 1}`;

/** Human-readable lines describing the setup, for exports. Moved here from App.tsx so the report builds both states from one place. */
export function describeSetup(setup: Setup, prior: string | number, current: string | number, source: string): string[] {
  return [
    `Source: ${source}`,
    `Periods: ${prior} to ${current} (${setup.periodColumn}${setup.grain === "value" ? "" : ", by " + setup.grain})`,
    `Units column: ${setup.unitsColumn}`,
    `Sales column: ${setup.salesColumn}`,
    // Cost takes precedence over gross in cellsSql, so Setup lists gross only when cost is not set.
    ...(setup.grossColumn && !setup.costColumn ? [`Gross sales column: ${setup.grossColumn}`] : []),
    ...(setup.costColumn ? [`Cost column: ${setup.costColumn} (bridge is on margin)`] : []),
    ...setup.levels.map((level, i) => `Attribute ${i + 1}: ${level.name} (${level.columns.join(" + ")})`),
    `New and discontinued: ${setup.newAndDiscontinued === "full" ? "full sales, outside volume and mix" : "price difference only, units in volume"}`,
    ...setup.filters
      .filter((f) => f.values.length > 0)
      .map((f) => `Filter: ${f.column} ${f.mode === "include" ? "is one of" : "is not"} ${f.values.join(", ")}`),
  ];
}

/**
 * A self-contained HTML file, with no raw rows, so it can be emailed. By
 * default it holds the chart when one is given, the bridge, coverage, summary
 * and top movers, and names the file, the setup, its filter values and the
 * largest movers. With
 * omitNames it holds no chart, mover rows show ranks instead of names,
 * attribute labels fall back to column names, and Setup leaves out the file
 * name and filter values.
 */
export function buildReport(input: {
  config: BridgeConfig;
  result: BridgeResult;
  chartUrl?: string;
  description: string[];
  setup?: Setup;
  source?: string;
  movers: { label: string; rows: Record<string, unknown>[]; columns: string[] };
  priceBands: PriceBucket[];
  accounts?: { column: string; groups: AccountGroup[] };
  omitNames?: boolean;
}): string {
  const { config, result } = input;
  const omit = input.omitNames === true;
  const t = terms(config);
  // Every coverage row sits at the full configuration, so the share is complete whatever its last bits say.
  const complete = result.coverage.length > 0 && result.coverage.every((c) => c.level === config.levels.length);
  const safeLevels = config.levels.map((level, i) => ({ ...level, name: safeAttributeName(level, i) }));
  const safeConfig: BridgeConfig = { ...config, levels: safeLevels };
  const safeEffects = result.effects.map((e) => {
    if (!e.key.startsWith("mix_")) return e;
    const index = Number(e.key.slice(4)) - 1;
    const safe = safeLevels[index]?.name ?? `Attribute ${index + 1}`;
    return { ...e, label: `Mix: ${safe}` };
  });
  const viewEffects = omit ? safeEffects : result.effects;
  const rounded = roundEffects(result.priorSales, result.currentSales, viewEffects);
  const viewResult = { ...result, effects: viewEffects };
  const viewCoverage = omit
    ? result.coverage.map((c) => ({ ...c, label: coverageLabel(safeConfig, c.level) }))
    : result.coverage;
  const paragraphs = commentary(viewResult, omit ? safeConfig : config, rounded);
  const safeMoversLabel = safeLevels[0]?.name ?? input.movers.label;
  const viewMoversLabel = omit ? safeMoversLabel : input.movers.label;
  const row = (cells: string[], tag = "td") =>
    `<tr>${cells.map((c, i) => `<${tag}${i > 0 ? ' class="n"' : ""}>${c}</${tag}>`).join("")}</tr>`;
  const bridge = [
    row([cell(`${measureName(config)} ${config.prior}`), whole(rounded.prior), ""]),
    ...viewEffects.map((e, i) =>
      row([cell(e.label), signedWhole(rounded.values[i]), signedPercent(shareOfPrior(e.value, result.priorSales))]),
    ),
    row([cell(`${measureName(config)} ${config.current}`), whole(rounded.current), ""]),
  ];
  const moverLabels = moverHeader(config).slice(2, 3 + MOVER_EFFECTS.length);
  const movers = input.movers.rows.map((r, i) => {
    const shown = wholeMoversRow(r, config.levels.length);
    return row([
      omit ? String(i + 1) : cell(input.movers.columns.map((c) => r[c] ?? "(blank)").join(" / ")),
      ...[shown.change, ...shown.parts].map(signedWhole),
    ]);
  });
  const summarySentence = omit
    ? "It holds totals, a written summary and the setup, leaves out the file name, filter values, mover names and chart, and holds no rows."
    : "It holds totals and a written summary, names the file, the setup, its filter values and the largest movers, and holds no rows.";
  const hasStructured = input.setup != null && input.source != null;
  const setupRows = (() => {
    if (!omit) {
      if (hasStructured) {
        return describeSetup(input.setup!, input.config.prior, input.config.current, input.source!).map((line) =>
          row(line.split(": ", 2).map(cell)),
        );
      }
      return input.description.map((line) => row(line.split(": ", 2).map(cell)));
    }
    if (!hasStructured) return [];
    const setup = input.setup!;
    const periodValue = `${input.config.prior} to ${input.config.current} (${setup.periodColumn}${setup.grain === "value" ? "" : ", by " + setup.grain})`;
    return [
      row([cell("Source"), cell("left out")]),
      row([cell("Periods"), cell(periodValue)]),
      row([cell("Units column"), cell(setup.unitsColumn)]),
      row([cell("Sales column"), cell(setup.salesColumn)]),
      ...(setup.grossColumn && !setup.costColumn
        ? [row([cell("Gross sales column"), cell(setup.grossColumn)])]
        : []),
      ...(setup.costColumn ? [row([cell("Cost column"), cell(`${setup.costColumn} (bridge is on margin)`)])] : []),
      ...safeLevels.map((safe, i) => row([cell(`Attribute ${i + 1}`), cell(safe.name)])),
      row([
        cell("New and discontinued"),
        cell(
          setup.newAndDiscontinued === "full"
            ? "full sales, outside volume and mix"
            : "price difference only, units in volume",
        ),
      ]),
      ...setup.filters
        .filter((f) => f.values.length > 0)
        .map(() => row([cell("Filter"), cell("left out")])),
    ];
  })();
  /** A heading and its table. A table wider than the page scrolls by itself, and its heading names it there. */
  const section = (heading: string, rows: string, plain = true) => `<h2>${heading}</h2>
<div class="scroll" role="region" aria-label="${heading}" tabindex="0"><table${plain ? ' class="plain"' : ""}>${rows}</table></div>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${markup(t.bridgeTitle)}: ${markup(config.prior)} to ${markup(config.current)}</title>
<style>
body{font:14px/1.5 "Instrument Sans",system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;color:${INK.text};max-width:900px;margin:32px auto;padding:0 20px;overflow-wrap:break-word}
h1,h2{font-family:"Newsreader",Georgia,serif;font-weight:500;line-height:1.15}h1{font-size:30px;letter-spacing:-.03em;margin:0 0 8px}h2{font-size:21px;letter-spacing:-.02em;margin:32px 0 8px}
p{margin:0 0 10px}.muted{color:${INK["text-3"]}}
table{border-collapse:collapse;width:100%}td,th{padding:5px 8px;border-bottom:1px solid ${INK.grid};text-align:left}
th{font-weight:500;color:${INK["text-2"]};border-bottom-color:${INK.text}}
.n{text-align:right;font-variant-numeric:tabular-nums}tr:first-child td,tr:last-child td{font-weight:600}
.plain tr td{font-weight:400}img{max-width:100%}.scroll{overflow-x:auto;margin:0 0 8px}@media print{.scroll{overflow:visible}}
</style></head><body>
<h1>${markup(t.bridgeTitle)}: ${markup(config.prior)} to ${markup(config.current)}</h1>
<p class="muted">Created ${new Date().toISOString().slice(0, 10)} with PVM Bridge. ${summarySentence}</p>
${paragraphs.map((p) => `<p>${markup(p)}</p>`).join("\n")}
${omit ? "" : input.chartUrl ? `<img alt="Waterfall chart of the bridge" src="${input.chartUrl}">` : ""}
${section("Bridge", row(["", "Amount", t.ofPrior], "th") + bridge.join(""), false)}
${section(
    markup(t.matchedHeading),
    row(["Compared against", "Share", "Configurations"], "th") +
      viewCoverage.map((c) => row([cell(c.label), matchedPercent(c.share, complete), whole(c.cells)])).join(""),
  )}
${section(`Largest movers by ${markup(viewMoversLabel)}`, row([cell(viewMoversLabel), ...moverLabels], "th") + movers.join(""))}
${section(
    markup(t.bandsHeading),
    row([t.bandsChange, t.matchedShare, t.priceEffectHead], "th") +
      input.priceBands.map((b) => row([cell(b.label), percent(b.share), signedWhole(b.priceEffect)])).join(""),
  )}
${
  input.accounts
    ? section(
        `Change by ${markup(input.accounts.column)}`,
        row(["Group", "Count", "Change"], "th") +
          input.accounts.groups
            .map((g) => row([cell(g.status[0].toUpperCase() + g.status.slice(1)), whole(g.count), signedWhole(g.change)]))
            .join(""),
      )
    : ""
}
${section("Setup", setupRows.join(""))}
</body></html>`;
}
