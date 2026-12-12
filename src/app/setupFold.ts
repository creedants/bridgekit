/**
 * Whether the setup is in view beside its result.
 *
 * - `required`: no current result to fold it behind, so it shows and cannot be folded.
 * - `open`: the visitor is editing beside a current result and may fold it.
 * - `folded`: the result has the full width.
 */
export type SetupFold = "required" | "open" | "folded";

export type SetupFoldEvent =
  | { type: "calculated" }
  /** A calculation failed or was refused. */
  | { type: "failed" }
  /** Whether the result on the page is the one this setup gives: false once the setup changes, or with no result. */
  | { type: "standing"; current: boolean }
  /** The visitor pressed Edit setup. */
  | { type: "toggle" };

/** The one decision every part of the page reads: a calculation folds the setup, and only a visitor or a problem opens it. */
export function foldSetup(fold: SetupFold, event: SetupFoldEvent): SetupFold {
  switch (event.type) {
    case "calculated":
      return "folded";
    case "failed":
      return fold === "folded" ? "open" : fold;
    case "standing":
      if (!event.current) return "required";
      // A change that was undone leaves the setup where the visitor is working in it.
      return fold === "required" ? "open" : fold;
    case "toggle":
      if (fold === "required") return fold;
      return fold === "folded" ? "open" : "folded";
  }
}
