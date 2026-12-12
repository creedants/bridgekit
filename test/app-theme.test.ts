import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { INK } from "../src/app/report.ts";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const withoutComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

const TOKENS = withoutComments(read("src/tokens.css"));
const HOME = withoutComments(read("src/site/home.css"));
const STYLES = withoutComments(read("src/app/styles.css"));
const SITE = withoutComments(read("src/site/site.css"));
const NOT_FOUND = read("public/404.html");
const FAVICON = read("public/favicon.svg");
const APP_PAGE = read("app/index.html");

const PUBLIC_PAGES = [
  "index.html", "guide.html", "method.html", "price-volume-mix-analysis.html", "grouping-level.html",
  "privacy.html", "terms.html", "pay/index.html", "public/404.html",
];

/** The home page colors the tool also has. styles.css uses the tool's role names for them, never these. */
const BRAND = ["--ink", "--paper", "--blue", "--lime", "--paper-text", "--paper-rule", "--paper-wash"];
/** Every brand color, tint and shade of the two looks before this one. The chart's own colors, the error red and the first look's blue are in use, so they are not here. */
const OLD_PALETTE = [
  "#f4bf3a", "#42203d", "#6a4b64", "#e7d3e2", "#faf6f9", "#9c8196", "#7a5f73", "#33182f", "#f6edf4", "#f0e6ee", "#fff6e0",
  "#1f0d1c", "#2a1227", "#4a2444", "#a99a8c", "#dccfbf", "#ddd1c0", "#f7f2ea", "#fbf8f3", "#f6eef4", "#fbf7fa", "#e6c366",
  "#183b7a", "#eaf0fa", "#14181f", "#4a5360", "#dde1e6", "#c4cad3", "#f5f6f8", "#e6e9ed",
];

/** The custom properties declared in every top-level `selector { ... }` block of a stylesheet. */
function vars(css: string, selector: string): Map<string, string> {
  const found = new Map<string, string>();
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const block of css.matchAll(new RegExp(`(?:^|[{};\\s])${escaped}\\s*\\{([^}]*)\\}`, "g"))) {
    for (const declaration of block[1].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
      found.set(declaration[1], declaration[2].trim());
    }
  }
  return found;
}

/** Follows `var(--x)` through one file's properties to the value it ends at, with hex lower-cased. */
function resolve(file: string, properties: Map<string, string>, name: string): string {
  let value = properties.get(name);
  const seen = new Set([name]);
  let ref: RegExpExecArray | null;
  while (value !== undefined && (ref = /^var\((--[\w-]+)\)$/.exec(value))) {
    assert.ok(!seen.has(ref[1]), `${file} ${name} refers to itself through ${ref[1]}`);
    seen.add(ref[1]);
    value = properties.get(ref[1]);
  }
  assert.ok(value !== undefined, `${file} has no value for ${name}`);
  return value.toLowerCase();
}

const TOOL = vars(TOKENS, ":root");
const tool = (name: string) => resolve("src/tokens.css", TOOL, name);
const HOME_ROOT = vars(HOME, ":root");

test("the tool's brand colours equal the home page's", () => {
  for (const name of BRAND) {
    const home = HOME_ROOT.get(name);
    assert.ok(home, `src/site/home.css :root has no ${name}`);
    assert.equal(
      TOOL.get(name)?.toLowerCase(),
      home.toLowerCase(),
      `src/tokens.css ${name} is ${TOOL.get(name)} but src/site/home.css ${name} is ${home}: the palette lives in both; change both`,
    );
  }
});

test("the report's colours equal the tool's", () => {
  for (const [key, value] of Object.entries(INK)) {
    assert.ok(TOOL.has(`--${key}`), `src/app/report.ts INK.${key} names no --${key} in src/tokens.css: key INK by role name`);
    assert.equal(value.toLowerCase(), tool(`--${key}`), `src/app/report.ts INK.${key} is ${value} but src/tokens.css --${key} is ${tool(`--${key}`)}`);
  }
});

test("the 404 page's own copy of the colors and sizes equals the home page's, on a desktop and on a phone", () => {
  // In both files the first :root holds every width and the last one is the phone block's. The home page has another
  // between them for a size the 404 page does not use.
  const roots = (css: string) => [...css.matchAll(/:root\s*\{[^}]*\}/g)].map((match) => vars(match[0], ":root"));
  const copied = roots(withoutComments(NOT_FOUND));
  const ours = roots(HOME);
  assert.equal(copied.length, 2, "public/404.html no longer has one :root and one phone :root");
  for (const name of ["--ink", "--paper", "--blue", "--lime", "--title", "--body", "--edge"]) {
    assert.ok(copied[0].has(name), `public/404.html :root has no ${name}: it is served without a build, so it needs its own copy`);
  }
  for (const [at, where] of [[0, ":root"], [-1, "phone :root"]] as const) {
    const home = ours.at(at);
    for (const [name, value] of copied.at(at) ?? []) {
      assert.equal(value, home?.get(name), `public/404.html ${where} ${name} is ${value} but src/site/home.css has ${home?.get(name)}: change both`);
    }
  }
});

test("public pages take every color but the mark's white bars from a name in :root", () => {
  const colour = /#[0-9a-f]{3,8}\b|\b(?:rgb|hsl|oklch|oklab|lab|lch|color)a?\(/i;
  assert.equal(colour.exec(HOME.replace(/:root\s*\{[^}]*\}/, ""))?.[0], undefined, "src/site/home.css uses a color outside :root: name it there");
  assert.equal(colour.exec(SITE)?.[0], undefined, "src/site/site.css uses a color of its own: use a name from home.css");
  assert.equal(colour.exec(withoutComments(/<style>([\s\S]*?)<\/style>/.exec(NOT_FOUND)?.[1] ?? "").replace(/:root\s*\{[^}]*\}/, ""))?.[0], undefined, "public/404.html uses a color outside :root: name it there");
  for (const page of PUBLIC_PAGES) {
    const painted = [...read(page).matchAll(/\b(?:fill|stroke|stop-color|style)="([^"]*)"/g)].map((match) => match[1]);
    for (const value of painted) {
      if (value === "#fff") continue; // the mark's white bars
      assert.equal(colour.exec(value)?.[0], undefined, `${page} paints ${value}: use a name from src/site/home.css`);
    }
  }
});

test("the favicon is the mark in the header, in the same blue", () => {
  const shapes = (svg: string) => [...svg.matchAll(/<rect\b[^>]*>/g)].map((match) => match[0]);
  const blue = HOME_ROOT.get("--blue") ?? "";
  for (const page of PUBLIC_PAGES) {
    const mark = /<a class="brand" href="\/">(<svg[\s\S]*?<\/svg>)/.exec(read(page));
    assert.ok(mark, `${page} has no mark in its header`);
    assert.deepEqual(shapes(mark[1].replace("var(--blue)", blue)), shapes(FAVICON), `${page} draws a mark that differs from public/favicon.svg`);
  }
});

test("the tool loads Instrument Sans from this site, as the home page does", () => {
  const face = (css: string, file: string) => {
    const block = [...css.matchAll(/@font-face\s*\{([^}]*)\}/g)].map((m) => m[1]).find((b) => /Instrument Sans/.test(b));
    assert.ok(block, `${file} has no Instrument Sans @font-face`);
    const field = (name: string) => new RegExp(`${name}\\s*:\\s*([^;]+);`).exec(block)?.[1].replaceAll('"', "").trim();
    return { family: field("font-family"), src: field("src"), weight: field("font-weight"), style: field("font-style"), display: field("font-display") };
  };
  const ours = face(TOKENS, "src/tokens.css");
  assert.equal(ours.src, 'url(/fonts/instrument-sans.woff2) format(woff2)', "src/tokens.css loads Instrument Sans from somewhere other than /fonts/instrument-sans.woff2");
  assert.deepEqual(ours, face(HOME, "src/site/home.css"), "src/tokens.css and src/site/home.css declare Instrument Sans differently: keep one font file cached across pages");
  const preload = [...APP_PAGE.matchAll(/<link\b[^>]*>/g)].map((m) => m[0]).find((tag) => tag.includes('href="/fonts/instrument-sans.woff2"'));
  assert.ok(preload, "app/index.html does not preload /fonts/instrument-sans.woff2");
  assert.match(preload, /rel="preload"/, "app/index.html's font link is not rel=preload");
  assert.match(preload, /as="font"/, "app/index.html's font preload has no as=font");
  assert.match(preload, /\scrossorigin\b/, "app/index.html's font preload has no crossorigin, so the browser fetches the font twice");
});

/** Writes each `rgb(r g b` or `rgba(r, g, b` as the hex the old palette is listed in. */
const rgbAsHex = (css: string) =>
  css.replace(/rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/g, (_, ...rgb) => "#" + rgb.slice(0, 3).map((part) => Number(part).toString(16).padStart(2, "0")).join(""));

/** The shade behind the saved bridge dialog is still the old plum. Delete this when styles.css changes it. */
const OLD_BACKDROP = "background: rgb(66 32 61 / 0.25)";

test("nothing uses a colour of an old palette, apart from the saved bridge dialog's backdrop", () => {
  const files = ["src/tokens.css", "src/app/styles.css", "src/app/report.ts", "src/site/home.css", "src/site/site.css", "public/favicon.svg", "app/index.html", ...PUBLIC_PAGES];
  for (const file of files) {
    const text = rgbAsHex(read(file).toLowerCase().replace(OLD_BACKDROP, ""));
    for (const old of OLD_PALETTE) assert.ok(!text.includes(old), `${file} still uses the old palette colour ${old}`);
    const name = /--(sun|plum|plum-2|blush|cream)\b/.exec(text);
    assert.equal(name, null, `${file} still names the old palette colour ${name?.[0]}`);
  }
  const brand = new RegExp(`var\\((${BRAND.join("|")})\\)`).exec(STYLES);
  assert.equal(brand, null, `src/app/styles.css uses ${brand?.[0]}: style with role tokens such as --text or --accent, not brand colours`);
});
