import { Fragment, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  measureName,
  type BridgeConfig,
  type BridgeResult,
  type DataCheck,
  type Query,
  type TieOut,
} from "../engine.ts";
import { roundEffects, shownTotal, type RoundedBridge } from "../summary.ts";
import { matchedPercent, shareOfPrior, signedPercent, signedWhole, whole } from "./format.ts";
import { bridgeStory } from "./bridgeStory.ts";
import { terms, type Terms } from "./report.ts";
import type { Setup } from "./setup.ts";
import { Accounts, accountGuess } from "./results/Accounts.tsx";
import { Check, checkWarnings, useWholeRowWarning } from "./results/Check.tsx";
import { Movers } from "./results/Movers.tsx";
import { PriceChanges } from "./results/PriceChanges.tsx";
import { PriceGaps } from "./results/PriceGaps.tsx";
import { Kpi, matchLabel } from "./results/shared.tsx";
import { SetupCheck } from "./results/SetupCheck.tsx";
import { Summary } from "./results/Summary.tsx";
import { Trend } from "./results/Trend.tsx";
import { Unmatched } from "./results/Unmatched.tsx";
import { SmallBridges, splitPicture } from "./SmallBridges.tsx";
import { Waterfall } from "./Waterfall.tsx";

export interface Run {
  /** Text columns of the loaded file, for views that group by any column. */
  textColumns: string[];
  /** Every period in the loaded window, oldest first, for the trend view. */
  periods: string[];
  /** Human-readable lines describing the setup, for exports. */
  description: string[];
  /** Structured setup and file name, so the ticked report rebuilds Setup without copying values. */
  setup: Setup;
  source: string;
  /** Whether the data is one of the built-in samples, not the visitor's file. */
  sample: boolean;
  /** Data-row Excel formulas with no saved result, read as blank. Zero for a CSV, a paste, or a sample. */
  formulaBlanks: number;
  /** The engine's sentence when the amounts are too large to add up exactly, read when the bridge was calculated. */
  amounts: string | null;
  config: BridgeConfig;
  result: BridgeResult;
  check: DataCheck;
  /** Money on the file and after the filters, in whole dollars, for the tie-out on the Data check tab. */
  tieOut: TieOut;
  ms: number;
}

type Tab = "bridge" | "movers" | "accounts" | "price" | "gaps" | "trend" | "unmatched" | "setup" | "check";

/** The key terms under the KPI row, so a reader meets each word where it first appears. */
export const resultTerms = (t: Terms, config: BridgeConfig) =>
  [
    "Like-for-like price: The price change on configurations sold in both periods.",
    "Configuration: One combination of attribute values, such as A-100, Large, Red.",
    t.volumeNote,
    t.mixNote,
    config.newAndDiscontinued === "full"
      ? "With Full sales selected, Volume and Mix cover continuing configurations only, using prior averages from those configurations."
      : "",
  ].filter(Boolean).join("\n");

/** What the short words in charts stand for. */
export const CHART_TERMS =
  "K, M and B in charts mean thousand, million and billion. Discont. configs is short for discontinued configurations.";

/** WAI-ARIA tabs with automatic activation: the index a key moves to, or null for a key the strip ignores. */
export function tabAfterKey(key: string, at: number, count: number): number | null {
  if (count === 0) return null;
  if (key === "ArrowRight") return (at + 1) % count;
  if (key === "ArrowLeft") return (at - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

/**
 * The report's names choice. App owns it so it survives the keyed Results remount.
 * Optional so a direct render of Results without the choice still compiles; a missing
 * choice reads unticked and ignores ticks.
 */
export interface NamesChoice {
  omitNames?: boolean;
  onOmitNames?: (next: boolean) => void;
}

/**
 * Whether App still finds the run current. Results is keyed by run.id and never sees the
 * current setup, so App decides; a missing value reads stale, which keeps a report from
 * being saved for a run nobody has checked.
 */
export interface Freshness {
  fresh?: boolean;
  /**
   * Whether the period views in the database belong to this setup, so a live read
   * is this run's input. A missing value reads as belonging.
   */
  viewsCurrent?: boolean;
}

/** The setup this result came from, as the Edit setup button sees it. Absent while the setup has to stay open. */
export interface SetupControl {
  setup?: {
    /** The id of the element the button shows and hides. */
    id: string;
    open: boolean;
    onToggle: () => void;
  };
}

export function Results(props: { run: Run; query: () => Promise<Query> } & NamesChoice & Freshness & SetupControl) {
  const { run } = props;
  const { config } = run;
  const t = terms(config);
  // A bridge line that only exists for some data is left out when it is exactly zero.
  const result = {
    ...run.result,
    effects: run.result.effects.filter((e) => e.key !== "no_units" || e.value !== 0),
  };
  const shown = roundEffects(result.priorSales, result.currentSales, result.effects);
  const combined = withCombinedMix(result, shown);
  // The tabs that re-query the mutable view read it only while the run and its
  // views are current; a temp table fixed at calculation time needs no such guard.
  const viewQuery = props.fresh === false || props.viewsCurrent === false ? null : props.query;
  const [tab, setTab] = useState<Tab>("bridge");
  const [sortBy, setSortBy] = useState("change");
  // The account column outlives a tab change, so a reader who comes back finds the column they picked.
  const [accountColumn, setAccountColumn] = useState(() => accountGuess(run.textColumns));
  const ids = useId();
  const panelId = `${ids}panel`;
  const tabId = (entry: Tab) => `${ids}tab-${entry}`;
  const tabEls = useRef<(HTMLButtonElement | null)[]>([]);
  const panelEl = useRef<HTMLDivElement>(null);
  const mixCount = run.result.effects.filter((e) => e.key.startsWith("mix_")).length;
  // With many attributes the chart gets crowded, so mix starts combined.
  const [combineMix, setCombineMix] = useState(mixCount > 4);

  const change = result.currentSales - result.priorSales;
  const story = bridgeStory(measureName(config), result.effects, shown);
  const changePercent = signedPercent(shareOfPrior(change, result.priorSales));
  const priceEffect = result.effects.filter((e) => e.key.startsWith("price")).reduce((sum, e) => sum + e.value, 0);
  const exact = result.coverage.find((c) => c.level === config.levels.length)?.share ?? 0;
  // Every reported coverage row sits at the full configuration, so the matched share is complete
  // whatever the last bits of the computed share say.
  const complete = result.coverage.length > 0 && result.coverage.every((c) => c.level === config.levels.length);
  // Gross sales split the price line in two; the explanation belongs to the first.
  const firstPrice = result.effects.findIndex((e) => e.key.startsWith("price"));
  const showMovers = (key: string) => {
    setSortBy(key.startsWith("mix_") ? "mix" : key.startsWith("price") || key === "cost_rate" ? "price" : key);
    setTab("movers");
  };
  const fileWarnings = useWholeRowWarning(run, props.query);
  const warnings = checkWarnings(run, fileWarnings.warnings);

  const tabs: { id: Tab; label: string }[] = [
    { id: "bridge", label: "Bridge" },
    { id: "movers", label: "Movers" },
    { id: "accounts", label: "Accounts" },
    { id: "price", label: "Price changes" },
    { id: "gaps", label: "Price gaps" },
    { id: "trend", label: "Trend" },
    { id: "unmatched", label: "Unmatched" },
    { id: "setup", label: "Setup check" },
    { id: "check", label: warnings.length ? `Data check (${warnings.length})` : "Data check" },
  ];
  // A selected tab's label is bolder and so wider, so the strip can only tell how far to scroll once it has rendered.
  const openTab = (id: Tab) => {
    const panel = panelEl.current;
    // A new panel is short until its figures load. A scroll call while that shortens the page leaves the page moved, so
    // the old height stands until the call is made.
    if (panel) panel.style.minHeight = `${panel.offsetHeight}px`;
    flushSync(() => setTab(id));
    const opened = tabEls.current[tabs.findIndex((entry) => entry.id === id)];
    opened?.focus();
    opened?.scrollIntoView({ inline: "nearest", block: "nearest", behavior: "instant" });
    if (panel) panel.style.minHeight = "";
  };

  return (
    <>
      <div className="title-row">
        <h1 className="results-title" tabIndex={-1} aria-describedby={ids + "story"}>Price-volume-mix bridge</h1>
        <span>{config.prior} to {config.current}</span>
        {props.setup && (
          <button className="edit-setup" aria-expanded={props.setup.open} aria-controls={props.setup.id} onClick={props.setup.onToggle}>
            Edit setup
            {props.setup.open && <span aria-hidden="true">×</span>}
          </button>
        )}
      </div>
      <div className="takeaway" id={ids + "story"}>
        <p>
          {story.headline}
          {changePercent && shown.current !== shown.prior && <> <span>({changePercent})</span></>}
        </p>
        {story.detail && <p>{story.detail}</p>}
      </div>
      <div className="kpis">
        <Kpi label={`${measureName(config)} ${config.prior}`} value={whole(shown.prior)} />
        <Kpi label={`${measureName(config)} ${config.current}`} value={whole(shown.current)} />
        <Kpi label="Like-for-like price" value={signedWhole(shownTotal(shown, result.effects, "price"))} note={signedPercent(shareOfPrior(priceEffect, result.priorSales))} />
        <Kpi label="Matched exactly" value={matchedPercent(exact, complete)} note={t.exactNote} />
      </div>
      <details className="definitions">
        <summary>How to read these numbers</summary>
        <div className="hint">
          {resultTerms(t, config).split("\n").map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
      </details>

      <div className="view-nav">
        <label className="view-picker">
          All views <span aria-hidden="true">⌄</span>
          <select value={tab} onChange={(e) => openTab(e.target.value as Tab)}>
            {tabs.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
        <div className="tabs" role="tablist" aria-label="Result views">
          {tabs.map((entry, i) => (
            <button
              key={entry.id}
              ref={(el) => {
                tabEls.current[i] = el;
              }}
              role="tab"
              className={entry.id === "price" || entry.id === "unmatched" ? "group-start" : undefined}
              id={tabId(entry.id)}
              aria-selected={tab === entry.id}
              aria-controls={panelId}
              // The roving tabindex follows the selection, so the strip needs no second focus state.
              tabIndex={tab === entry.id ? 0 : -1}
              onClick={() => openTab(entry.id)}
              onKeyDown={(e) => {
                const next = tabAfterKey(e.key, i, tabs.length);
                if (next === null) return;
                // Home, End and the arrows would move the page or the strip without this.
                e.preventDefault();
                openTab(tabs[next].id);
              }}
            >
              {entry.label}
            </button>
          ))}
        </div>
      </div>

      {/* The Trend, Setup check and Data check panels hold no control of their own, so the panel is their Tab stop. */}
      <div role="tabpanel" ref={panelEl} id={panelId} aria-labelledby={tabId(tab)} tabIndex={0}>
        {tab === "bridge" && (
          <>
            <div className="bridge">
              <Waterfall
                result={combineMix ? combined.result : result}
                shown={combineMix ? combined.shown : shown}
                controls={
                  mixCount > 1 && (
                    <>
                      <label className="check">
                        <input type="checkbox" checked={combineMix} onChange={(e) => setCombineMix(e.target.checked)} />
                        Combine mix
                      </label>{" "}
                      <span className="hint">Shows the mix steps of all attributes as one Mix bar.</span>
                    </>
                  )
                }
                priorLabel={String(config.prior)}
                currentLabel={String(config.current)}
                below={() => splitPicture(run)}
                footer={<Summary run={run} result={result} shown={shown} query={props.query} fresh={props.fresh !== false && props.viewsCurrent !== false} omitNames={props.omitNames} onOmitNames={props.onOmitNames} />}
                onSelect={showMovers}
              />
              <div className="figures">
                <div className="steps">
                  <table>
                    <thead>
                      <tr><th>Bridge</th><th className="num">Amount</th><th className="num">% of prior</th></tr>
                    </thead>
                    <tbody>
                      <tr className="total"><td>{measureName(config)} {config.prior}</td><td className="num">{whole(shown.prior)}</td><td /></tr>
                      {result.effects.map((e, i) => (
                        <Fragment key={e.key}>
                          <tr className={i === firstPrice ? "chosen" : undefined}>
                            <td>{e.label}</td>
                            <td className="num">{signedWhole(shown.values[i])}</td>
                            <td className="num">{signedPercent(shareOfPrior(e.value, result.priorSales))}</td>
                          </tr>
                          {i === firstPrice && (
                            <tr className="why-row">
                              <td colSpan={3}>
                                <PriceCoverage
                                  heading={t.whichCount}
                                  percent={matchedPercent(exact, complete)}
                                  of={t.exactNote}
                                  share={complete ? 1 : exact}
                                  onMovers={() => {
                                    showMovers(e.key);
                                    // The link leaves with its panel, so focus moves to the tab it opened.
                                    openTab("movers");
                                  }}
                                />
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      ))}
                      <tr className="total"><td>{measureName(config)} {config.current}</td><td className="num">{whole(shown.current)}</td><td /></tr>
                    </tbody>
                  </table>
                </div>
                {run.amounts && <p className="notice">{run.amounts}</p>}
                {signNote(result.effects, config.newAndDiscontinued) && (
                  <p className="hint">{signNote(result.effects, config.newAndDiscontinued)}</p>
                )}
                <h3>{t.matchedHeading}</h3>
                <table>
                  <thead>
                    <tr><th>Compared against</th><th className="num">Share</th><th className="num">Configurations</th></tr>
                  </thead>
                  <tbody>
                    {result.coverage.map((c) => (
                      <tr key={c.level}>
                        <td>{matchLabel(config, c.level)}</td>
                        <td className="num">{matchedPercent(c.share, complete)}</td>
                        <td className="num">{whole(c.cells)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="hint">
                  What did not match exactly is in “New configurations”; see the Unmatched tab. {t.sharesNote}
                </p>
                <p className="hint">
                  New configurations sold in the current period but not the prior one. Discontinued configurations sold in
                  the prior period but not the current one.
                </p>
                <p className="hint">{CHART_TERMS}</p>
              </div>
            </div>
            <SmallBridges run={run} query={props.query} fresh={props.fresh !== false && props.viewsCurrent !== false} />
          </>
        )}
        {tab === "accounts" && (
          <Accounts run={run} query={viewQuery} column={accountColumn} onColumn={setAccountColumn} />
        )}
        {tab === "gaps" && <PriceGaps run={run} query={props.query} />}
        {tab === "trend" && <Trend run={run} query={viewQuery} />}
        {tab === "setup" && <SetupCheck run={run} query={viewQuery} />}
        {tab === "price" && <PriceChanges run={run} query={props.query} />}
        {tab === "movers" && <Movers run={run} query={props.query} sortBy={sortBy} onSortBy={setSortBy} />}
        {tab === "unmatched" && <Unmatched run={run} query={props.query} />}
        {tab === "check" && (
          <Check
            run={run}
            warnings={warnings}
            warningsKnown={fileWarnings.resolved}
            warningsFailed={fileWarnings.failed}
            query={props.query}
          />
        )}
      </div>
    </>
  );
}

/** What share of the business the price line covers, beside that line in the bridge table. */
function PriceCoverage(props: { heading: string; percent: string; of: string; share: number; onMovers: () => void }) {
  return (
    <div className="why">
      <h3>{props.heading}</h3>
      <p>Only exact matches count as price.</p>
      <div className="meter" aria-hidden="true">
        <i style={{ width: `${Math.min(Math.max(props.share, 0), 1) * 100}%` }} />
      </div>
      <p>
        <strong>{props.percent}</strong> {props.of} matched an exact prior configuration.
      </p>
      <button className="link" onClick={props.onMovers}>See price in Movers →</button>
    </div>
  );
}

/**
 * The same bridge with the per-attribute mix lines added into one, and the amounts its chart labels
 * print beside it. `shown` holds the table's rounded values, so every label quotes the table.
 */
export function withCombinedMix(
  result: Run["result"],
  shown: RoundedBridge,
): { result: Run["result"]; shown: RoundedBridge } {
  const mixes = result.effects.filter((e) => e.key.startsWith("mix_"));
  if (mixes.length < 2) return { result, shown };
  const combined = { key: "mix_all", label: "Mix", value: mixes.reduce((sum, e) => sum + e.value, 0) };
  const first = result.effects.indexOf(mixes[0]);
  const effects = [
    ...result.effects.slice(0, first),
    combined,
    ...result.effects.slice(first).filter((e) => !e.key.startsWith("mix_")),
  ];
  // The Mix bar prints the sum of the table's rounded mix lines. Re-rounding the combined effect list
  // would move a unit, so the other steps keep the table's values and only this bar is summed.
  const mixShown = shownTotal(shown, result.effects, "mix_");
  const at = new Map(result.effects.map((e, i) => [e.key, i]));
  return {
    result: { ...result, effects },
    shown: {
      prior: shown.prior,
      current: shown.current,
      values: effects.map((e) => {
        if (e.key === "mix_all") return mixShown;
        const index = at.get(e.key);
        return index === undefined ? e.value : (shown.values[index] ?? e.value);
      }),
    },
  };
}

/**
 * A step whose sign a reader would not expect: discontinued configurations that add sales, or new ones that take
 * sales away. Both come from the difference against the nearest comparable group, so at full sales there is no note.
 */
export function signNote(
  effects: readonly { key: string; value: number }[],
  newAndDiscontinued: BridgeConfig["newAndDiscontinued"],
): string | null {
  if (newAndDiscontinued === "full") return null;
  const sentences: string[] = [];
  if (effects.some((e) => e.key === "discontinued" && e.value > 0)) {
    sentences.push("Discontinued configurations is an increase here. The line is not the sales that were lost.");
  }
  if (effects.some((e) => e.key === "new_config" && e.value < 0)) {
    sentences.push("New configurations is a decrease here. The line is not the new sales.");
  }
  if (sentences.length === 0) return null;
  return `${sentences.join(" ")} It is the difference from the nearest comparable group, which can go either way.`;
}
