import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { applyFeatureBlocks } from "../scripts/feature-blocks.ts";
import { percent, signedPercent, signedWhole, whole } from "../src/app/format.ts";
import { openDatabase } from "../src/duckdb.ts";
import { effectColumns, priceDistribution, priceGaps, runBridge } from "../src/engine.ts";
import { roundEffects } from "../src/summary.ts";
import { resolveSample } from "../src/synth.ts";

const ORIGIN = "https://pvmbridge.com";
const GITHUB = "https://github.com/creedants/bridgekit";
const APP_TITLE = "Free Price-Volume-Mix Calculator | PVM Bridge";
const APP_DESCRIPTION =
  "Calculate a sales or margin bridge from Excel or CSV. Compare two periods, explore product mix and export the results. Your file stays in your browser.";
const TERMS_DESCRIPTION =
  "The terms for using PVM Bridge: the free tool, the open-source license, what we provide and what we do not, and how to contact us.";
const PRO_FEATURES =
  "Planned features include saved workspaces across devices, shared setups for a team, PowerPoint export and AI commentary on each bridge.";
const PRICING_TEXT =
  `Free $0 The whole tool. No row limit. Open the tool → Pro is planned. $19 per user per month, expected ${PRO_FEATURES} AI commentary would send the bridge totals, never your file, to Anthropic's Claude. See the privacy page Follow on GitHub`;

type Page = { file: string; address: string };

const PAGES: Page[] = [
  { file: "index.html", address: `${ORIGIN}/` },
  { file: "guide.html", address: `${ORIGIN}/guide.html` },
  { file: "method.html", address: `${ORIGIN}/method.html` },
  { file: "privacy.html", address: `${ORIGIN}/privacy.html` },
  { file: "terms.html", address: `${ORIGIN}/terms.html` },
  {
    file: "price-volume-mix-analysis.html",
    address: `${ORIGIN}/price-volume-mix-analysis.html`,
  },
  { file: "grouping-level.html", address: `${ORIGIN}/grouping-level.html` },
  { file: "app/index.html", address: `${ORIGIN}/app/` },
];

const ROOT_PAGES = PAGES.filter((page) => !page.file.includes("/"));
const IMAGE_PAGES = ["guide.html"];

function readPage(file: string): string {
  return readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
}

// The committed sitemap, parsed once, so each page's date can be checked against it.
const SITEMAP_LASTMOD = new Map(
  [...readFileSync(new URL("../public/sitemap.xml", import.meta.url), "utf8").matchAll(/<loc>([^<]*)<\/loc><lastmod>([^<]*)<\/lastmod>/g)].map(
    (match) => [match[1], match[2]],
  ),
);

function classTokensOf(attributes: Map<string, string>): string[] {
  return (attributes.get("class") ?? "").split(/\s+/).filter(Boolean);
}

function collapseSpaces(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

const FEATURE_BLOCK = /<!-- feature:(!?[a-z-]+) -->[\s\S]*?<!-- \/feature:\1 -->/g;

function visibleWordsOf(html: string): string[] {
  const withoutHead = html.replace(/<head>[\s\S]*?<\/head>/i, " ");
  const withoutFeatures = withoutHead.replace(FEATURE_BLOCK, " ");
  const withoutComments = withoutFeatures.replace(/<!--[\s\S]*?-->/g, " ");
  const withoutTags = withoutComments.replace(/<[^>]+>/g, " ");
  const decoded = withoutTags
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
  return collapseSpaces(decoded).split(" ").filter(Boolean);
}

function headOf(file: string, html: string): string {
  const head = /<head>([\s\S]*?)<\/head>/.exec(html);
  assert.ok(head, `${file} has no <head>: add the page head block`);
  return head[1];
}

function titlesOf(html: string): string[] {
  return [...html.matchAll(/<title>([\s\S]*?)<\/title>/g)].map((match) =>
    match[1].trim(),
  );
}

function descriptionsOf(html: string): string[] {
  return [...html.matchAll(/<meta\s+name="description"\s+content="([^"]*)"/g)].map(
    (match) => match[1].trim(),
  );
}

function canonicalsOf(html: string): string[] {
  return [
    ...html.matchAll(/<link\s+rel="canonical"\s+href="([^"]*)"/g),
  ].map((match) => match[1].trim());
}

function attributesOf(tag: string): Map<string, string> {
  const attributes = new Map<string, string>();
  for (const match of tag.matchAll(/\s([a-zA-Z][a-zA-Z0-9-]*)="([^"]*)"/g)) {
    attributes.set(match[1], match[2]);
  }
  return attributes;
}

function pngSizeOf(file: string, src: string): { width: number; height: number } {
  assert.ok(
    src.startsWith("/img/") && src.endsWith(".png"),
    `${file} has an image src ${src}: point it at a PNG under /img/`,
  );
  const path = new URL(`../public${src}`, import.meta.url);
  assert.ok(
    existsSync(path),
    `${file} points at ${src}, which is missing: add the PNG under public${src}`,
  );
  const png = readFileSync(path);
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

test("every page names one title, one description and one canonical", () => {
  for (const page of PAGES) {
    const head = headOf(page.file, readPage(page.file));
    const titles = titlesOf(head);
    assert.equal(
      titles.length,
      1,
      `${page.file} has ${titles.length} <title> elements in <head>: give it exactly one <title>`,
    );
    const descriptions = descriptionsOf(head);
    assert.equal(
      descriptions.length,
      1,
      `${page.file} has ${descriptions.length} <meta name="description"> elements in <head>: give it exactly one`,
    );
    const canonicals = canonicalsOf(head);
    assert.equal(
      canonicals.length,
      1,
      `${page.file} has ${canonicals.length} canonical links in <head>: give it exactly one <link rel="canonical" href="${page.address}" />`,
    );
    assert.equal(
      canonicals[0],
      page.address,
      `${page.file} has canonical ${canonicals[0]} but its address is ${page.address}: make them the same address`,
    );
  }
});

test("every page has its own title and its own description", () => {
  const titles = new Map<string, string>();
  const descriptions = new Map<string, string>();
  for (const page of PAGES) {
    const head = headOf(page.file, readPage(page.file));
    const title = titlesOf(head)[0];
    const titleOwner = titles.get(title);
    assert.ok(
      titleOwner === undefined,
      `${page.file} shares its title "${title}" with ${titleOwner}: write a title that names this page`,
    );
    titles.set(title, page.file);

    const description = descriptionsOf(head)[0];
    assert.ok(
      typeof description === "string" && description.trim() !== "",
      `${page.file} has no <meta name="description"> content: describe the page in one sentence`,
    );
    const descriptionOwner = descriptions.get(description);
    assert.ok(
      descriptionOwner === undefined,
      `${page.file} shares its description with ${descriptionOwner}: describe this page in its own sentence`,
    );
    descriptions.set(description, page.file);
  }
});

test("the app page carries the tool contract strings", () => {
  const head = headOf("app/index.html", readPage("app/index.html"));
  assert.equal(
    titlesOf(head)[0],
    APP_TITLE,
    `app/index.html title is "${titlesOf(head)[0]}" but should be "${APP_TITLE}": use the tool title`,
  );
  assert.equal(
    descriptionsOf(head)[0],
    APP_DESCRIPTION,
    `app/index.html description does not match the tool description: use "${APP_DESCRIPTION}"`,
  );
});

test("the gallery images declare their size, live in a picture and have AVIF sources", () => {
  for (const file of IMAGE_PAGES) {
    const html = readPage(file);
    const images = [...html.matchAll(/<img\b[^>]*>/g)];
    assert.ok(images.length > 0, `${file} has no <img> elements: add its gallery images`);
    for (const image of images) {
      const attributes = attributesOf(image[0]);
      const src = attributes.get("src") ?? "";
      const alt = attributes.get("alt");
      assert.ok(
        alt !== undefined && alt.trim() !== "",
        `${file} has an image ${src} with no alt text: write what the image shows`,
      );
      assert.equal(
        attributes.get("decoding"),
        "async",
        `${file} has an image ${src} without decoding="async": add it to the <img>`,
      );
      assert.equal(
        attributes.get("loading"),
        "lazy",
        `${file} has an image ${src} without loading="lazy": add it to the <img>`,
      );
      const size = pngSizeOf(file, src);
      assert.equal(
        attributes.get("width"),
        String(size.width),
        `${file} has an image ${src} with width ${attributes.get("width") ?? "missing"} but the PNG is ${size.width} pixels wide: set width="${size.width}"`,
      );
      assert.equal(
        attributes.get("height"),
        String(size.height),
        `${file} has an image ${src} with height ${attributes.get("height") ?? "missing"} but the PNG is ${size.height} pixels tall: set height="${size.height}"`,
      );

      const index = image.index;
      const open = html.lastIndexOf("<picture>", index);
      const close = html.indexOf("</picture>", index);
      assert.ok(
        open !== -1 &&
          close !== -1 &&
          open < index &&
          html.lastIndexOf("</picture>", index) < open,
        `${file} has an image ${src} outside a <picture>: wrap it in <picture> with a <source type="image/avif" srcset="/img/....avif" />`,
      );
      const block = html.slice(open, close);
      const source = /<source\s+type="image\/avif"\s+srcset="([^"]*)"/.exec(block);
      assert.ok(
        source !== null,
        `${file} has an image ${src} in a <picture> with no AVIF source: add <source type="image/avif" srcset="/img/....avif" />`,
      );
      const avif = source[1];
      assert.ok(
        avif.startsWith("/img/") && avif.endsWith(".avif"),
        `${file} has an image ${src} with AVIF source ${avif}: point it at a .avif under /img/`,
      );
      assert.ok(
        existsSync(new URL(`../public${avif}`, import.meta.url)),
        `${file} has an image ${src} with AVIF source ${avif}, which is missing: generate public${avif} with avifenc`,
      );
    }
  }
});

test("below 720px the Guide shows a phone crop of each picture, with its own size", () => {
  const phone: string[] = [];
  for (const [picture] of readPage("guide.html").matchAll(/<picture>.*?<\/picture>/gs)) {
    const sources = [...picture.matchAll(/<source\b[^>]*>/g)].map(([tag]) => attributesOf(tag));
    // A browser takes the first source that fits, so the phone crops come before the wide AVIF.
    assert.deepEqual(
      sources.map((source) => [source.get("media"), source.get("type")]),
      [
        ["(max-width: 719px)", "image/avif"],
        ["(max-width: 719px)", "image/png"],
        [undefined, "image/avif"],
      ],
    );
    const [avif, png] = sources;
    const crop = png.get("srcset") ?? "";
    const size = pngSizeOf("guide.html", crop);
    assert.equal(avif.get("srcset"), crop.replace(/\.png$/, ".avif"));
    assert.ok(existsSync(new URL(`../public${avif.get("srcset")}`, import.meta.url)), `${avif.get("srcset")} is missing`);
    for (const source of [avif, png]) {
      assert.deepEqual([source.get("width"), source.get("height")], [String(size.width), String(size.height)], crop);
    }
    // The smallest words in these crops are 14px and a picture is taken at scale 2. The Guide gives it 326px on a 360px screen.
    assert.ok((14 * 326) / (size.width / 2) >= 11, `${crop} is ${size.width} pixels wide: its words come out under 11px on a 360px screen`);
    phone.push(crop);
  }
  assert.deepEqual(phone, ["/img/g-bridge-phone.png", "/img/g-price-phone.png", "/img/g-setup-phone.png"]);
});

test("every root page footer links to the PVM analysis and grouping level pages", () => {
  for (const page of ROOT_PAGES) {
    const html = readPage(page.file);
    const footer = /<footer>([\s\S]*?)<\/footer>/.exec(html);
    assert.ok(footer, `${page.file} has no <footer>: add the shared footer links`);
    const body = footer[1];
    const guide = body.indexOf('<a href="/guide.html">');
    assert.ok(
      guide !== -1,
      `${page.file} footer has no guide link: keep the shared footer links`,
    );
    const analysis = body.indexOf('<a href="/price-volume-mix-analysis.html">');
    assert.ok(
      analysis !== -1,
      `${page.file} footer has no PVM analysis link: add <a href="/price-volume-mix-analysis.html">PVM analysis</a> after the guide link`,
    );
    const grouping = body.indexOf('<a href="/grouping-level.html">');
    assert.ok(
      grouping !== -1,
      `${page.file} footer has no grouping level link: add <a href="/grouping-level.html">Grouping level</a> after the PVM analysis link`,
    );
    assert.ok(
      analysis > guide,
      `${page.file} footer puts the PVM analysis link before the guide link: move it after <a href="/guide.html">Guide</a>`,
    );
    assert.ok(
      grouping > guide,
      `${page.file} footer puts the grouping level link before the guide link: move it after <a href="/guide.html">Guide</a>`,
    );
  }
});

type GraphNode = Record<string, unknown>;

function graphOf(file: string, html: string, types: readonly string[]): Map<string, GraphNode> {
  const blocks = [
    ...html.matchAll(
      /<script\s+type="application\/ld\+json">([\s\S]*?)<\/script>/g,
    ),
  ];
  assert.equal(
    blocks.length,
    1,
    `${file} has ${blocks.length} application/ld+json blocks: keep exactly one block after the twitter:card line`,
  );
  let data: Record<string, unknown> = {};
  try {
    data = JSON.parse(blocks[0][1]) as Record<string, unknown>;
  } catch {
    assert.fail(
      `${file} has an application/ld+json block that is not valid JSON: write it as one valid object`,
    );
  }
  const extra = Object.keys(data).filter((key) => key !== "@context" && key !== "@graph");
  assert.deepEqual(
    extra,
    [],
    `${file} structured data has keys beside @context and @graph (${extra.join(", ")}): keep only those two at the top and put every fact in a @graph node`,
  );
  assert.equal(
    data["@context"],
    "https://schema.org",
    `${file} structured data has @context ${String(data["@context"])}: use "https://schema.org"`,
  );
  const structured = data["@graph"];
  if (!Array.isArray(structured)) {
    assert.fail(
      `${file} structured data has no @graph array: put the ${types.join(" and ")} nodes in one @graph`,
    );
  }
  const nodes = structured.filter(
    (node): node is GraphNode =>
      typeof node === "object" && node !== null && !Array.isArray(node),
  );
  assert.equal(
    nodes.length,
    structured.length,
    `${file} @graph holds ${structured.length - nodes.length} entries that are not objects: make every @graph entry a node`,
  );
  const found = nodes.map((node) => String(node["@type"])).sort();
  assert.deepEqual(
    found,
    [...types].sort(),
    `${file} @graph holds ${found.join(", ")}: keep exactly one ${types.join(" node and one ")} node`,
  );
  return new Map(nodes.map((node) => [String(node["@type"]), node]));
}

function checkHomeStructuredData(file: string, html: string): void {
  const graph = graphOf(file, html, ["WebSite", "Organization"]);
  assert.deepEqual(
    graph.get("WebSite"),
    {
      "@type": "WebSite",
      name: "PVM Bridge",
      url: `${ORIGIN}/`,
      publisher: { "@id": `${ORIGIN}/#organization` },
    },
    `${file} WebSite node does not match the site's name, url and publisher: use the plain fields only`,
  );
  const organization = graph.get("Organization");
  assert.deepEqual(
    organization,
    {
      "@type": "Organization",
      "@id": `${ORIGIN}/#organization`,
      name: "PVM Bridge",
      url: `${ORIGIN}/`,
      logo: `${ORIGIN}/img/logo-512.png`,
      email: "support@pvmbridge.com",
      sameAs: GITHUB,
    },
    `${file} Organization node does not match the site's details: keep name, url, logo, email and sameAs only`,
  );

  const logo = new URL(String(organization.logo));
  assert.equal(
    logo.origin,
    ORIGIN,
    `${file} Organization logo is ${logo.origin}: point it at this site`,
  );
  const size = pngSizeOf(file, logo.pathname);
  assert.deepEqual(
    size,
    { width: 512, height: 512 },
    `${file} Organization logo is ${size.width}x${size.height}: render public${logo.pathname} at 512x512`,
  );
}

test("the home page carries one structured-data block with WebSite and Organization", () => {
  checkHomeStructuredData("index.html", readPage("index.html"));
});

test("the home page carries fewer than 750 visible words", () => {
  // Only one grouping shows at a time, a screen reader's full amounts stand beside the short ones, and the line .fixed holds stands in for the switch.
  const html = readPage("index.html")
    .replace(/<div class="water model"[\s\S]*?<\/div>\s*<\/div>\s*<\/div>/, "")
    .replace(/<p class="summary fixed">[\s\S]*?<\/p>/, "")
    .replace(/<span class="(?:model|sr)"[^>]*>[^<]*<\/span>/g, "");
  const words = visibleWordsOf(html);
  assert.ok(words.length < 750, `index.html shows ${words.length} words: cut the page to fewer than 750`);
});

test("the home page has exactly one h1 and it reads See why sales moved.", () => {
  const headings = [
    ...readPage("index.html").matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi),
  ];
  assert.equal(
    headings.length,
    1,
    `index.html has ${headings.length} <h1> elements: give the page exactly one heading`,
  );
  assert.equal(
    collapseSpaces(headings[0][1]),
    "See why sales moved.",
    `index.html h1 is "${collapseSpaces(headings[0][1])}": use the mockup headline "See why sales moved."`,
  );
});

test("the lead explains the input and the three effects in bridge order", () => {
  const lead = /<p class="lead">([\s\S]*?)<\/p>/i.exec(readPage("index.html"));
  assert.ok(lead);
  assert.match(lead[1], /Excel.*CSV.*price, volume and product mix/i);
});

test("the home page title and description name price-volume-mix", () => {
  const head = headOf("index.html", readPage("index.html"));
  assert.ok(
    titlesOf(head)[0].toLowerCase().includes("price-volume-mix"),
    `index.html title is "${titlesOf(head)[0]}": keep price-volume-mix in the title, since the h1 no longer names it`,
  );
  assert.ok(
    descriptionsOf(head)[0].toLowerCase().includes("price-volume-mix"),
    "index.html meta description does not name price-volume-mix: keep the term in the description, since the h1 no longer names it",
  );
});

test("the home page shows no axis note and no picture caption", () => {
  const html = readPage("index.html");
  for (const removed of [
    "Value axis starts at 40M, not zero, so the steps are visible.",
    "The Bridge tab on the built-in sample: 1,000,000 made-up sales lines.",
    'class="axis-note"',
    'class="under"',
  ]) {
    assert.ok(
      !html.includes(removed),
      `index.html contains ${removed}: the owner removed the chart captions from the home page`,
    );
  }
});

const HOME_LINKS = [
  "/app/",
  "/guide.html",
  "/method.html",
  "/price-volume-mix-analysis.html",
  "/grouping-level.html",
  "/privacy.html",
  "/terms.html",
];

test("the home page links to the tool, the guide and every reference page", () => {
  const hrefs = new Set(
    [...readPage("index.html").matchAll(/<a\b[^>]*\shref="([^"]*)"/gi)].map(
      (match) => match[1],
    ),
  );
  for (const link of HOME_LINKS) {
    assert.ok(
      hrefs.has(link),
      `index.html has no <a href="${link}">: add the link so the page still points at every page it describes`,
    );
  }
});

test("the home page loads nothing from another host and runs no script", () => {
  const html = readPage("index.html");
  const scripts = [...html.matchAll(/<script\b[^>]*>/gi)].map((match) => match[0]);
  assert.equal(
    scripts.length,
    1,
    `index.html has ${scripts.length} <script> elements: keep only the one application/ld+json block`,
  );
  assert.ok(
    /type="application\/ld\+json"/.test(scripts[0]),
    "index.html has a script that is not the application/ld+json block: the home page runs no script",
  );

  assert.equal(
    /\son[a-z]+\s*=/i.test(html),
    false,
    "index.html has an inline event handler: the page runs no script, so attach no onload or onclick",
  );
  assert.equal(
    /javascript:/i.test(html),
    false,
    "index.html has a javascript: URL: link to a real address instead",
  );
  const css = readFileSync(new URL("../src/site/home.css", import.meta.url), "utf8");
  for (const remote of css.matchAll(/url\(\s*["']?(https?:)?\/\//gi)) {
    assert.fail(
      `src/site/home.css loads ${remote[0]}: serve every font and image from this site`,
    );
  }

  for (const tag of html.matchAll(/<[a-z][^>]*>/gi)) {
    const attributes = attributesOf(tag[0]);
    for (const [name, value] of attributes) {
      if (!/^(https?:)?\/\//.test(value)) continue;
      if (
        name === "href" &&
        tag[0].startsWith("<link") &&
        attributes.get("rel") === "canonical"
      ) {
        continue;
      }
      if (
        name === "content" &&
        tag[0].startsWith("<meta") &&
        (attributes.get("property") ?? "").startsWith("og:")
      ) {
        continue;
      }
      if (name === "href" && tag[0].startsWith("<a") && value === GITHUB) continue;
      assert.fail(
        `index.html has ${name}="${value}": load nothing from another host, apart from the canonical address, the og: values and the GitHub link`,
      );
    }
  }
});

test("the home page keeps its own stylesheet", () => {
  const html = readPage("index.html");
  assert.ok(
    /<link\b[^>]*\shref="\/src\/site\/home\.css"/.test(html),
    "index.html does not link /src/site/home.css: keep the home page stylesheet separate from src/site/site.css",
  );
  for (const page of ROOT_PAGES) {
    if (page.file === "index.html") continue;
    assert.ok(
      !readPage(page.file).includes("/src/site/home.css"),
      `${page.file} links /src/site/home.css: only the home page uses it`,
    );
  }
  const path = new URL("../src/site/home.css", import.meta.url);
  assert.ok(
    existsSync(path),
    "src/site/home.css is missing: add the home page stylesheet it links",
  );
  assert.equal(
    /@import/.test(readFileSync(path, "utf8")),
    false,
    "src/site/home.css imports another stylesheet: keep the home page stylesheet self-contained",
  );
});

test("the home page keeps the counts sentence for the counts build", () => {
  const html = readPage("index.html");
  const counts = applyFeatureBlocks(html, { counts: true });
  assert.ok(
    counts.includes("No tracking scripts."),
    "the counts build of index.html does not say No tracking scripts.: keep the feature:counts block in the privacy paragraph",
  );
  assert.equal(
    counts.includes("No analytics."),
    false,
    "the counts build of index.html still says No analytics.: keep the two counts blocks paired so the filter drops one",
  );
  const free = applyFeatureBlocks(html, { counts: false });
  assert.ok(
    free.includes("No analytics."),
    "the build without page counts does not say No analytics.: keep the feature:!counts block in the privacy paragraph",
  );
  assert.equal(
    free.includes("No tracking scripts."),
    false,
    "the build without page counts still says No tracking scripts.: keep the two counts blocks paired so the filter drops one",
  );
});

test("the description lengths and the terms description follow the contract", () => {
  const grouping = descriptionsOf(headOf("grouping-level.html", readPage("grouping-level.html")))[0];
  assert.ok(
    grouping.length <= 160,
    `grouping-level.html description is ${grouping.length} characters: cut it to 160 or fewer`,
  );
  const terms = descriptionsOf(headOf("terms.html", readPage("terms.html")))[0];
  assert.equal(
    terms,
    TERMS_DESCRIPTION,
    `terms.html description is "${terms}": use "${TERMS_DESCRIPTION}"`,
  );
});

test("the app page ships one h1 and the description inside the root element", () => {
  const html = readPage("app/index.html");
  const headings = [...html.matchAll(/<h1>([\s\S]*?)<\/h1>/g)];
  assert.equal(
    headings.length,
    1,
    `app/index.html has ${headings.length} <h1> elements: give it exactly one`,
  );
  assert.equal(
    headings[0][1].trim(),
    "Price-volume-mix bridge tool",
    `app/index.html h1 is "${headings[0][1].trim()}": use "Price-volume-mix bridge tool"`,
  );
  const root = html.indexOf('<div id="root">');
  assert.ok(
    root !== -1,
    `app/index.html has no <div id="root">: keep the mount point the app replaces`,
  );
  const rootEnd = html.indexOf("</div>", root);
  assert.ok(
    rootEnd !== -1,
    `app/index.html has no closing </div> after <div id="root">: close the mount point`,
  );
  const headingIndex = headings[0].index ?? -1;
  assert.ok(
    headingIndex > root && headingIndex < rootEnd,
    `app/index.html puts its h1 outside <div id="root">: move the fallback inside the mount point`,
  );
  const paragraph = [...html.matchAll(/<p>([\s\S]*?)<\/p>/g)].find(
    (match) => match[1].trim() === APP_DESCRIPTION,
  );
  assert.ok(
    paragraph !== undefined,
    `app/index.html has no <p> holding the tool description: add <p>${APP_DESCRIPTION}</p> inside <div id="root">`,
  );
  const paragraphIndex = paragraph.index ?? -1;
  assert.ok(
    paragraphIndex > root && paragraphIndex < rootEnd,
    `app/index.html puts the description paragraph outside <div id="root">: move it inside the mount point`,
  );
});

test("the app mount point contains the fallback margin so the page does not shift", () => {
  const head = headOf("app/index.html", readPage("app/index.html"));
  const rules = [...head.matchAll(/<style>([\s\S]*?)<\/style>/g)].map(
    (match) => /#root\s*\{([^}]*)\}/.exec(match[1]),
  );
  const root = rules.find((rule) => rule !== null);
  assert.ok(
    root,
    "app/index.html <head> has no #root rule: add <style>#root { display: flow-root; }</style> after the favicon link so the fallback margin cannot collapse out of the mount point",
  );
  const declarations = root[1];
  assert.ok(
    /display:\s*flow-root/.test(declarations),
    `app/index.html #root rule says "${declarations.trim()}" without display: flow-root: set it so the fallback margin cannot collapse out of the mount point`,
  );
});

/** The text and links of the Pricing section, up to the next section. */
function pricingOf(html: string): string {
  const section = /<section class="plans [^"]*" id="pricing">([\s\S]*?)<\/section>/.exec(html);
  assert.ok(section, 'index.html has no Pricing section with id="pricing"');
  return section[1];
}

test("the Pricing section promises the planned features and nothing more", () => {
  const html = readPage("index.html");
  const promised = `${PRO_FEATURES}</p>`;
  assert.ok(html.includes(promised), `index.html does not say "${PRO_FEATURES}"`);
  for (const [build, features] of BUILDS) {
    const pricing = (page: string) => textOf(pricingOf(applyFeatureBlocks(page, features)));
    assert.equal(pricing(html), PRICING_TEXT, `the Pricing section of the ${build} build says something other than the approved plans`);
    const added = html.replace(promised, `${promised}<p>Automatic forecasting.</p>`);
    assert.notEqual(pricing(added), PRICING_TEXT, "a feature added to the Pro plan goes unnoticed");
  }
});

test("the styled images scale their width and let the height follow", () => {
  const css = readFileSync(new URL("../src/site/site.css", import.meta.url), "utf8");
  const gallery = /\.gallery img\s*\{([^}]*)\}/.exec(css);
  assert.ok(
    gallery,
    "src/site/site.css has no .gallery img rule: keep the gallery image width and add height: auto",
  );
  assert.ok(
    /width:\s*100%/.test(gallery[1]),
    "src/site/site.css .gallery img does not scale its width: keep width: 100%",
  );
  assert.ok(
    /height:\s*auto/.test(gallery[1]),
    "src/site/site.css .gallery img has no height: auto: add it so the picture keeps the PNG aspect ratio",
  );

  const guide = readPage("guide.html");
  for (const image of guide.matchAll(/<img\b[^>]*>/g)) {
    const attributes = attributesOf(image[0]);
    const src = attributes.get("src") ?? "";
    const style = attributes.get("style") ?? "";
    assert.ok(
      /width:\s*100%/.test(style),
      `guide.html image ${src} has no width: 100% in its inline style: keep the width it had`,
    );
    assert.ok(
      /height:\s*auto/.test(style),
      `guide.html image ${src} has no height: auto in its inline style: append it so the picture keeps the PNG aspect ratio`,
    );
  }
});

test("the home page names price-volume-mix (PVM) analysis above the headline", () => {
  assert.match(
    readPage("index.html"),
    /<p class="topic">Price-volume-mix \(PVM\) analysis<\/p>\s*<h1>/,
    "index.html does not say Price-volume-mix (PVM) analysis right above the headline",
  );
});

test("the home page keeps the short introduction and omits redundant copy", () => {
  const text = textOf(readPage("index.html"));
  assert.match(text, /Free\. No account\./);
  assert.doesNotMatch(text, /Also Accounts Trend|Your file stays in your browser|A bridge is a chart|No launch date yet|Who runs it/);
});

const SITE_PAGES = [
  "privacy.html",
  "terms.html",
  "guide.html",
  "method.html",
  "grouping-level.html",
  "price-volume-mix-analysis.html",
];

type Article = { file: string; published: string };

// datePublished has no visible copy on the page to check it against, so this table pins it.
const ARTICLES: readonly Article[] = [
  { file: "method.html", published: "2026-10-03" },
  { file: "guide.html", published: "2026-10-03" },
  { file: "price-volume-mix-analysis.html", published: "2026-10-03" },
  { file: "grouping-level.html", published: "2026-10-11" },
];

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

function longDateOf(datetime: string): string {
  const [year, month, day] = datetime.split("-").map(Number);
  return `${day} ${MONTHS[month - 1]} ${year}`;
}

function checkArticle(article: Article, html: string): void {
  const { file } = article;
  const line =
    /<h1>([^<]*)<\/h1>\s*<p class="date">Updated <time datetime="(\d{4}-\d{2}-\d{2})">([^<]+)<\/time>\.<\/p>/.exec(
      html,
    );
  assert.ok(
    line,
    `${file} has no Updated line straight under the h1: put <p class="date">Updated <time datetime="YYYY-MM-DD">D Month YYYY</time>.</p> right after the <h1>`,
  );
  const [, heading, datetime, shown] = line;
  assert.equal(
    shown,
    longDateOf(datetime),
    `${file} says Updated ${shown} but its datetime is ${datetime}: write ${longDateOf(datetime)} or fix the datetime`,
  );
  const node = graphOf(file, html, ["Article"]).get("Article");
  const headline = collapseSpaces(heading);
  const canonical = canonicalsOf(headOf(file, html))[0];
  assert.equal(
    node?.headline,
    headline,
    `${file} Article headline is ${String(node?.headline)}: set it to the h1, "${headline}"`,
  );
  assert.equal(
    node?.url,
    canonical,
    `${file} Article url is ${String(node?.url)}: set it to the canonical address, ${canonical}`,
  );
  assert.equal(
    node?.dateModified,
    datetime,
    `${file} Article dateModified is ${String(node?.dateModified)}: set it to the Updated datetime, ${datetime}`,
  );
  assert.deepEqual(
    node,
    {
      "@type": "Article",
      headline,
      url: canonical,
      datePublished: article.published,
      dateModified: datetime,
      description: descriptionsOf(headOf(file, html))[0],
      image: `${ORIGIN}/img/og-bridge.png`,
      publisher: { "@id": `${ORIGIN}/#organization`, "@type": "Organization", name: "PVM Bridge", url: `${ORIGIN}/` },
      author: { "@id": `${ORIGIN}/#organization`, "@type": "Organization", name: "PVM Bridge", url: `${ORIGIN}/` },
    },
    `${file} Article node does not match the page: keep headline, url, datePublished ${article.published}, dateModified, and the organization as publisher and author, and nothing else`,
  );
  const lastmod = SITEMAP_LASTMOD.get(canonical);
  assert.equal(
    lastmod,
    datetime,
    `${file} says Updated ${datetime} but public/sitemap.xml gives ${canonical} lastmod ${String(lastmod)}: run node scripts/sitemap.mjs, or change the date in scripts/sitemap.mjs and the page`,
  );
}

test("each article page says when it was updated, and its structured data agrees", () => {
  const listed = ARTICLES.map((article) => article.file).sort();
  const articles = SITE_PAGES.filter(
    (file) => file !== "privacy.html" && file !== "terms.html",
  ).sort();
  assert.deepEqual(
    listed,
    articles,
    `ARTICLES lists ${listed.join(", ")} but the article pages are ${articles.join(", ")}: list every site page except privacy and terms in ARTICLES with its first-published date`,
  );
  for (const article of ARTICLES) {
    checkArticle(article, readPage(article.file));
  }
});

test("privacy and terms say the date the sitemap gives them", () => {
  for (const file of ["privacy.html", "terms.html"]) {
    const address = `${ORIGIN}/${file}`;
    const lastmod = SITEMAP_LASTMOD.get(address);
    const line = /<p class="date">Last changed (\d{1,2} [A-Z][a-z]+ \d{4})\.<\/p>/.exec(readPage(file));
    assert.ok(
      line,
      `${file} has no Last changed line: put <p class="date">Last changed ${lastmod === undefined ? "D Month YYYY" : longDateOf(lastmod)}.</p> after its h1`,
    );
    const shown = line[1];
    assert.equal(
      shown,
      lastmod === undefined ? undefined : longDateOf(lastmod),
      `${file} says Last changed ${shown} but public/sitemap.xml gives ${address} lastmod ${String(lastmod)}, which is ${lastmod === undefined ? "no date" : longDateOf(lastmod)}: run node scripts/sitemap.mjs, or change the date in scripts/sitemap.mjs and the page`,
    );
  }
});

test("the structured-data checks reject a node the page does not describe", () => {
  const home = readPage("index.html");
  const homeWithThing = home.replace('"@graph":[', '"@graph":[{"@type":"Thing"},');
  assert.notEqual(homeWithThing, home, 'index.html has no "@graph":[ to add a node to');
  assert.throws(
    () => checkHomeStructuredData("index.html", homeWithThing),
    /index\.html @graph holds Organization, Thing, WebSite: keep exactly/,
  );
  const method = ARTICLES[0];
  const page = readPage(method.file);
  const pageWithThing = page.replace('"@graph":[', '"@graph":[{"@type":"Thing"},');
  assert.notEqual(pageWithThing, page, `${method.file} has no "@graph":[ to add a node to`);
  assert.throws(
    () => checkArticle(method, pageWithThing),
    /method\.html @graph holds Article, Thing: keep exactly/,
  );
});

test("the structured-data checks reject an extra key beside @context and @graph", () => {
  const home = readPage("index.html");
  const homeWithName = home.replace('{"@context"', '{"name":"PVM Bridge","@context"');
  assert.notEqual(homeWithName, home, 'index.html has no {"@context" to add a key to');
  assert.throws(
    () => checkHomeStructuredData("index.html", homeWithName),
    /index\.html structured data has keys beside @context and @graph \(name\)/,
  );
  const method = ARTICLES[0];
  const page = readPage(method.file);
  const pageWithName = page.replace('{"@context"', '{"name":"PVM Bridge","@context"');
  assert.notEqual(pageWithName, page, `${method.file} has no {"@context" to add a key to`);
  assert.throws(
    () => checkArticle(method, pageWithName),
    /method\.html structured data has keys beside @context and @graph \(name\)/,
  );
});

function blockOf(file: string, html: string, pattern: RegExp, name: string): string {
  const block = pattern.exec(html);
  assert.ok(block, `${file} has no ${name}: copy the home page's ${name} block`);
  return block[0];
}

const HEADER = /<header class="nav">[\s\S]*?<\/header>/;
const FOOTER = /<footer>[\s\S]*?<\/footer>/;

test("every site page carries the home page header, footer and look", () => {
  const home = readPage("index.html");
  const header = blockOf("index.html", home, HEADER, '<header class="nav">').replace(
    'href="#pricing"',
    'href="/#pricing"',
  );
  const footer = blockOf("index.html", home, FOOTER, "<footer>");
  for (const file of [...SITE_PAGES, "pay/index.html", "public/404.html"]) {
    const html = readPage(file);
    const remote = /<(?:link(?![^>]*rel="canonical")|script|img|source|iframe)\b[^>]*(?:src|srcset|href)="(?:https?:)?\/\/[^"]*"/i.exec(html);
    assert.equal(remote, null, `${file} loads ${remote?.[0]}: serve everything from this site`);
    assert.equal(
      blockOf(file, html, HEADER, '<header class="nav">'),
      header,
      `${file} header differs from the home page: copy index.html's <header class="nav"> block, with the Pricing link as href="/#pricing"`,
    );
    assert.equal(
      blockOf(file, html, FOOTER, "<footer>"),
      footer,
      `${file} footer differs from the home page: copy index.html's <footer> block`,
    );
    // The 404 page is served without a build, so it carries its own style. app-theme.test.ts checks its colors and sizes against home.css.
    if (file === "public/404.html") continue;
    assert.ok(
      /<link\b[^>]*\shref="\/src\/site\/site\.css"/.test(headOf(file, html)),
      `${file} does not link /src/site/site.css: keep the site stylesheet link in the head`,
    );
  }
  const css = readFileSync(new URL("../src/site/site.css", import.meta.url), "utf8");
  assert.ok(
    /@import\s+(url\()?["']\.\/home\.css["']\)?/.test(css),
    "src/site/site.css does not import ./home.css: import it so the site pages share the home page tokens, fonts, header and footer",
  );
  for (const remote of css.matchAll(/url\(\s*["']?(https?:)?\/\//gi)) {
    assert.fail(`src/site/site.css loads ${remote[0]}: serve every font and image from this site`);
  }
});

test("the guide and the PVM analysis page carry the corrected wording", () => {
  const guide = visibleWordsOf(readPage("guide.html")).join(" ");
  for (const sentence of [
    "Numbers written like 12,50 or 1.234,56 are read with the comma as the decimal mark when every value in the column is written that way. Whole numbers written like 9.600 or 1.234.567 are read with the dot between thousands when the file is separated by semicolons or a value has more than one dot. The Data check tab says when either happened.",
    "YTD Aug 2026 (year to date)",
  ]) {
    assert.ok(guide.includes(sentence), `guide.html does not say "${sentence}": restore it as plain text`);
  }
  const analysis = visibleWordsOf(readPage("price-volume-mix-analysis.html")).join(" ");
  for (const sentence of [
    "Sales went from 300 to 510.",
    "customers moved to more expensive products",
    "products that are more expensive or cheaper than average",
  ]) {
    assert.ok(
      analysis.includes(sentence),
      `price-volume-mix-analysis.html does not say "${sentence}": restore it as plain text`,
    );
  }
  for (const old of ["dearer", "300 to 660"]) {
    assert.ok(
      !analysis.includes(old),
      `price-volume-mix-analysis.html still says "${old}": the worked example goes from 300 to 510 and says more expensive`,
    );
  }
});

const REMEMBERING =
  "The tool can remember your column choices, attribute order and options in this browser, so the next file with the same columns opens with the same setup. It is off until you tick <b>Remember this setup in this browser</b>. Filter selections and your data are never stored. Unticking the box deletes what was stored. To move a setup to another computer or share it, choose <b>Save setup to file</b>.";

/** Exercise optional-feature wording with all flags enabled and with all flags disabled. */
const BUILDS: [string, Record<string, boolean>][] = [
  ["all optional features", { ai: true, counts: true, workspaces: true }],
  ["no optional features", {}],
];

test("the guide says remembering a setup is opt-in", () => {
  for (const [build, features] of BUILDS) {
    const html = applyFeatureBlocks(readPage("guide.html"), features);
    assert.ok(html.includes(`<p>${REMEMBERING}</p>`), `guide.html in the ${build} build does not hold the opt-in paragraph`);
    assert.ok(
      !html.includes("The tool remembers your column choices"),
      `guide.html in the ${build} build still says remembering is automatic`,
    );
  }
});

test("no site page says dearer or fell back to", () => {
  for (const page of PAGES) {
    for (const [build, features] of BUILDS) {
      const text = ` ${visibleWordsOf(applyFeatureBlocks(readPage(page.file), features)).join(" ")} `;
      for (const old of ["dearer", "fell back to"]) {
        assert.ok(
          !text.includes(old),
          `${page.file} in the ${build} build still says "${old}": use the wording the reader is meant to see`,
        );
      }
    }
  }
});

function textOf(html: string): string {
  return collapseSpaces(html.replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, ""));
}

test("both sample buttons open the sample under either grouping", () => {
  const html = readPage("index.html");
  const buttons = [...html.matchAll(/<a class="cta" href="([^"]*)">([\s\S]*?)<\/a>/g)].filter((match) => match[2].includes("sample"));
  assert.equal(buttons.length, 2, `index.html has ${buttons.length} sample buttons: keep one at the top and one at the end`);
  for (const [, href, inner] of buttons) {
    assert.equal(href, "/app/?sample", "a sample button no longer opens /app/?sample");
    // The page shows its own setup, so the button says which bridge opens when the page is on Model only.
    assert.match(inner, /<span class="full">Try it with sample data<\/span><span class="model" hidden>Open full sample<\/span>/);
  }
});

/** Every rule of home.css, those inside media queries included, as its selector and its declarations. */
function homeRules(): Array<{ selector: string; body: string }> {
  const css = readFileSync(new URL("../src/site/home.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({ selector: match[1].trim(), body: match[2] }));
}

test("the grouping switch is two native radios and starts on the full configuration", () => {
  const html = readPage("index.html");
  const group = /<div class="pick" hidden role="radiogroup" aria-label="([^"]+)">([\s\S]*?)<\/div>/.exec(html);
  assert.ok(group, "index.html has no named radio group");
  const radios = [...group[2].matchAll(/<label>[\s\S]*?<input type="radio" ([^>]*)\/>([^<]+)<\/span><strong>([^<]+)<\/strong><\/label>/g)];
  assert.deepEqual(radios.map((radio) => radio[2]), ["Full configuration", "Model only"], "the switch does not offer the two groupings by name");
  assert.ok(radios.every((radio) => radio[1].includes('name="group"')), "the two radios are not one group, so arrow keys cannot move between them");
  assert.deepEqual(radios.map((radio) => /\schecked\b/.test(radio[1])), [true, false], "the full configuration is not the one that starts selected");
  // A reload that restored Model only would show it under a switch the browser drew from the markup.
  assert.ok(radios.every((radio) => radio[1].includes('autocomplete="off"')), "a radio lets the browser restore an old choice");
});

test("a browser without :has() shows one complete grouping", () => {
  const rules = homeRules();
  const hides = rules.find((rule) => rule.selector === ".model");
  assert.ok(hides && /display:\s*none/.test(hides.body), "src/site/home.css does not hide the model grouping by default");
  for (const { selector } of rules.filter((rule) => rule.selector.includes(":has("))) {
    if (selector.startsWith("@supports")) continue;
    assert.ok(!selector.replace(/\([^()]*\)/g, "").includes(","), `src/site/home.css lists "${selector}" together: without :has() the whole list is dropped, so give it its own rule`);
  }
  for (const { selector } of rules.filter((rule) => /\.full\b/.test(rule.selector) && /display:\s*none/.test(rule.body))) {
    assert.ok(selector.includes(":has(#by-model:checked)"), `src/site/home.css hides the full grouping with "${selector}", which a browser without :has() would apply`);
  }
});

/** The page as a browser shows it when none of its styles arrive: every element but the hidden ones. */
function withoutStyles(html: string): string {
  const kept: string[] = [];
  let hiddenIn = 0;
  for (const [part, close, name, attributes] of html.matchAll(/<(\/?)([a-z][a-z0-9]*)((?:\s[^<>]*)?)>|<!--[\s\S]*?-->|[^<]+/gi)) {
    const leaf = !name || /^(?:area|br|hr|img|input|link|meta|source)$/i.test(name) || part.endsWith("/>");
    if (hiddenIn > 0) {
      if (!leaf) hiddenIn += close ? -1 : 1;
    } else if (name && !close && /\shidden(?=[\s=/]|$)/.test(attributes)) {
      if (!leaf) hiddenIn = 1;
    } else kept.push(part);
  }
  assert.equal(hiddenIn, 0, "a hidden element of the page is never closed");
  return kept.join("");
}

test("without its styles the home page shows one labelled bridge whose steps add up", () => {
  const html = withoutStyles(readPage("index.html"));
  assert.ok(!html.includes('class="model"') && !html.includes('class="water model"'), "index.html shows Model only content that nothing but a style hides");
  assert.ok(!textOf(html).includes("Model only") && !html.includes("<input"), "index.html offers the grouping switch without the styles that make it work");

  const amount = (text: string) => Number(text.replace("−", "-").replace(/[+,]/g, ""));
  const bars = [...html.matchAll(/<div role="listitem"[^>]*>([\s\S]*?)<\/div>/g)].map((bar) => /^(.+) ([+−]?[\d,]+)$/.exec(textOf(bar[1])));
  assert.equal(bars.length, 9, `index.html shows ${bars.length} bars: the full configuration has eight steps and the change`);
  const steps = bars.map((bar) => [bar?.[1], amount(bar?.[2] ?? "")] as const);
  assert.equal(steps.slice(0, -1).reduce((sum, [, value]) => sum + value, 0), steps[8][1], "the steps that show do not add up to the change");

  const labels = [...html.matchAll(/<p class="summary fixed">([\s\S]*?)<\/p>/g)].map((label) => textOf(label[1]));
  assert.deepEqual(labels, [`Like-for-like price · Full configuration ${pageAmount(steps[0][1])}`], "the bridge has no label that names its grouping and its price step");
  assert.ok(html.includes('<caption>Sample sales · <span class="full">Full configuration</span></caption>'), "the table does not name the grouping it shows");
});

test("every link inside a sentence keeps its words in a span for the focus ring", () => {
  // The home page has no link inside a sentence.
  const pages = ROOT_PAGES.map((page) => page.file).filter((file) => file !== "index.html");
  for (const file of [...pages, "pay/index.html", "public/404.html"]) {
    for (const [, block] of readPage(file).matchAll(/<(?:p|li|dd)\b[^>]*>([\s\S]*?)<\/(?:p|li|dd)>/g)) {
      for (const [link] of block.matchAll(/<a (?!class="(?:cta|line)")[^>]*>(?!<span>)[^<]*<\/a>/g)) {
        assert.fail(`${file} has ${link} inside a sentence: wrap its words in a <span>, which carries the focus ring while the link takes a full-size target`);
      }
    }
  }
});

const AI_WORKSPACE_BUILDS = [true, false].flatMap((ai) =>
  [true, false].map((workspaces) => ({ ai, workspaces })),
);

test("the Pro plan says it is planned and where AI commentary sends data", () => {
  for (const flags of AI_WORKSPACE_BUILDS) {
    const build = JSON.stringify(flags);
    const pricing = pricingOf(applyFeatureBlocks(readPage("index.html"), flags));
    const text = textOf(pricing);
    const planned = text.indexOf("Pro is planned.");
    const price = text.indexOf("$19 per user per month, expected");
    assert.ok(planned !== -1, `the Pro plan in the ${build} build does not say it is planned`);
    assert.ok(price > planned, `the Pro plan in the ${build} build lost its price`);
    assert.ok(
      text.includes("AI commentary would send the bridge totals, never your file, to Anthropic's Claude."),
      `the Pro plan in the ${build} build reads "${text}": say what AI commentary sends`,
    );
    const privacyLinks = [...pricing.matchAll(/<a\b[^>]*\shref="\/privacy\.html#([^"]+)"/gi)];
    assert.equal(privacyLinks.length, 1, `the Pro plan in the ${build} build has ${privacyLinks.length} privacy page links: keep one`);
    const privacy = applyFeatureBlocks(readPage("privacy.html"), flags);
    assert.ok(
      privacy.includes(`id="${privacyLinks[0][1]}"`),
      `the Pro plan in the ${build} build links to /privacy.html#${privacyLinks[0][1]}, which that build of privacy.html does not have`,
    );
  }
});

test("the guide shows the column table right after it says these columns:", () => {
  const html = readPage("guide.html");
  const colon = html.indexOf("these columns:</p>");
  assert.ok(colon !== -1, "guide.html no longer ends a paragraph with these columns:");
  const next = html.slice(colon + "these columns:</p>".length).trimStart();
  assert.ok(/^<div class="boxed[ "]/.test(next), "guide.html puts something between these columns: and the column table");
  const table = html.indexOf("</table>", colon);
  const numbers = html.indexOf("<p>Numbers written like 12,50", colon);
  assert.ok(numbers > table, "guide.html puts the numbers paragraph before the column table: move it after the table");
});

test("the guide says when to keep an attribute that describes the customer", () => {
  const guide = visibleWordsOf(readPage("guide.html")).join(" ");
  for (const sentence of [
    "Unless it describes the customer, not the product: that one goes last or can be left out.",
    "leaving it out raises the match rate",
  ]) {
    assert.ok(guide.includes(sentence), `guide.html does not say "${sentence}"`);
  }
  assert.ok(
    !guide.includes("If it barely moves price and raises the match rate"),
    "guide.html still says the attribute itself raises the match rate: say leaving it out raises it",
  );
});

const OPERATOR_FOOTER =
  "<span>PVM Bridge, run by Marcus Gibson. MIT license.</span>";
const TERMS_OPERATOR_TEXT =
  'PVM Bridge is run by Marcus Gibson, an individual in the United States. In these terms, "we" and "us" mean Marcus Gibson.';
const PRIVACY_OPERATOR_TEXT =
  'PVM Bridge is run by Marcus Gibson, an individual in the United States, who is responsible for the data this page describes. Write to <a href="mailto:support@pvmbridge.com"><span>support@pvmbridge.com</span></a> with any question about it.';

test("every page footer names Marcus Gibson as the person who runs PVM Bridge", () => {
  for (const page of ROOT_PAGES) {
    const footer = blockOf(page.file, readPage(page.file), FOOTER, "<footer>");
    const spans = footer.match(/<span>PVM Bridge[^<]*<\/span>/g) ?? [];
    assert.equal(
      spans.length,
      1,
      `${page.file} footer has ${spans.length} spans starting PVM Bridge: keep one span that reads ${OPERATOR_FOOTER}`,
    );
    assert.equal(
      spans[0],
      OPERATOR_FOOTER,
      `${page.file} footer says "${spans[0]}": restore ${OPERATOR_FOOTER}`,
    );
  }
});

test("the terms say who runs PVM Bridge, after the date and before Using the tool", () => {
  const html = readPage("terms.html");
  const date = /<p class="date">[\s\S]*?<\/p>/.exec(html);
  assert.ok(date, 'terms.html has no <p class="date">: restore the last changed line');
  const section = /<h2>Who runs PVM Bridge<\/h2>\s*<div class="text">\s*<p>([\s\S]*?)<\/p>/.exec(html);
  assert.ok(
    section,
    `terms.html has no <h2>Who runs PVM Bridge</h2> and the paragraph under it: restore them after the date line`,
  );
  assert.equal(
    collapseSpaces(section[1]),
    TERMS_OPERATOR_TEXT,
    `terms.html says "${collapseSpaces(section[1])}" who runs PVM Bridge: restore "${TERMS_OPERATOR_TEXT}"`,
  );
  const start = section.index;
  const dateEnd = date.index + date[0].length;
  assert.ok(
    start > dateEnd,
    "terms.html puts Who runs PVM Bridge before the date line: move it after <p class=\"date\">",
  );
  const using = html.indexOf("<h2>Using the tool</h2>");
  assert.ok(using !== -1, "terms.html has no <h2>Using the tool</h2>: keep the first section");
  assert.ok(
    start < using,
    "terms.html puts Who runs PVM Bridge after Using the tool: move it before that heading",
  );
});

test("the privacy page says who is responsible for the data in every build", () => {
  for (const [build, features] of BUILDS) {
    const html = applyFeatureBlocks(readPage("privacy.html"), features);
    const section = /<h2>Who is responsible<\/h2>\s*<div class="text">\s*<p>([\s\S]*?)<\/p>/.exec(html);
    assert.ok(
      section,
      `privacy.html in the ${build} build has no <h2>Who is responsible</h2> and the paragraph under it: restore them after Checking this yourself`,
    );
    assert.equal(
      collapseSpaces(section[1]),
      PRIVACY_OPERATOR_TEXT,
      `privacy.html in the ${build} build says "${collapseSpaces(section[1])}" about who is responsible: restore "${PRIVACY_OPERATOR_TEXT}"`,
    );
    const changes = html.indexOf('<h2 id="if-this-changes">');
    assert.ok(
      changes !== -1,
      `privacy.html in the ${build} build has no <h2 id="if-this-changes">: keep that heading where the page says it will be updated`,
    );
    assert.ok(
      section.index < changes,
      `privacy.html in the ${build} build puts Who is responsible after If this changes: move it before that heading`,
    );
  }
});

/** The page writes a minus sign where the tool writes a hyphen, and no plus on zero. */
const pageAmount = (value: number) => signedWhole(value).replace("-", "−");
const pageShort = (value: number) =>
  value === 0
    ? "0"
    : `${value > 0 ? "+" : "−"}${Math.abs(value) >= 1e6 ? `${(Math.abs(value) / 1e6).toFixed(2)}M` : `${(Math.abs(value) / 1e3).toFixed(1)}K`}`;
const amountOf = (text: string) => Number(text.replace("−", "-").replace(/[+,]/g, ""));

type Step = { key: string; value: number };
type Grouping = { prior: number; current: number; change: number; steps: Step[] };
const HOME_STEP: Record<string, string> = {
  price: "Price", volume: "Volume", mix_1: "Model mix", mix_2: "Finish mix", mix_3: "Color mix", mix_4: "Material mix",
  new_config: "New", discontinued: "Discontinued",
};
const ARTICLE_STEP: Record<string, string> = {
  price: "Price (like-for-like)", volume: "Volume", mix_1: "Mix: Model", mix_2: "Mix: Finish", mix_3: "Mix: Color", mix_4: "Mix: Material",
  new_config: "New configurations", discontinued: "Discontinued configurations",
};

/** The sample's bridge under both groupings, as the tool rounds it. `more` runs while the full bridge's cells are stored. */
async function sampleGroupings(rows: string | null, more?: (query: Awaited<ReturnType<typeof openDatabase>>, config: Parameters<typeof runBridge>[1]) => Promise<void>): Promise<{ full: Grouping; model: Grouping }> {
  const query = await openDatabase();
  const { sample, rows: count } = resolveSample(rows);
  await sample.create(query, count, "sales");
  const bridge = async (depth: number): Promise<Grouping> => {
    const config = {
      table: "sales",
      periodColumn: sample.setup.periodColumn,
      prior: 2025,
      current: 2026,
      unitsColumn: sample.setup.unitsColumn,
      salesColumn: sample.setup.salesColumn,
      levels: sample.setup.levels.slice(0, depth),
    };
    const result = await runBridge(query, config);
    const shown = roundEffects(result.priorSales, result.currentSales, result.effects);
    const byKey = new Map(result.effects.map((effect, index) => [effect.key, shown.values[index]]));
    assert.equal(byKey.get("no_units"), 0, "the sample now has sales with no units: add that step to the home page and the grouping article");
    const steps = effectColumns(config)
      .filter(({ key }) => key !== "no_units")
      .map(({ key }) => ({ key, value: byKey.get(key) ?? NaN }));
    if (depth > 1) await more?.(query, config);
    return { prior: shown.prior, current: shown.current, change: shown.current - shown.prior, steps };
  };
  return { full: await bridge(sample.setup.levels.length), model: await bridge(1) };
}

/** The top of the home chart's scale. Both groupings share it, so their bars compare. */
const CHART_TOP = 15_000_000;

type Bar = { label: string; short: string; exact: string; lo: number; hi: number; span: number; to: number };
function barsOf(html: string, kind: "full" | "model"): { bars: Bar[]; ticks: Array<[number, string]> } {
  const start = html.indexOf(`<div class="water ${kind}"`);
  assert.ok(start >= 0, `index.html has no ${kind} chart`);
  const body = html.slice(start, html.indexOf("\n            </div>", start));
  const number = (style: string, name: string) => Number(new RegExp(`--${name}: ([\\d.]+)%`).exec(style)?.[1] ?? NaN);
  return {
    bars: [
      ...body.matchAll(/<div role="listitem" class="col[^"]*" style="([^"]*)"><span class="cat">([^<]+)<\/span><span class="track"><i><\/i><\/span> <span class="val"><span hidden aria-hidden="true">([^<]+)<\/span><span class="sr">([^<]+)<\/span><\/span><\/div>/g),
    ].map(([, style, label, short, exact]) => ({
      label, short, exact, lo: number(style, "lo"), hi: number(style, "hi"), span: number(style, "span"), to: number(style, "to"),
    })),
    ticks: [...body.matchAll(/class="tick" hidden aria-hidden="true" style="bottom: ([\d.]+)%"><span>([^<]+)</g)].map((match) => [Number(match[1]), match[2]]),
  };
}

/** Keeps what one side of the switch shows. */
const sideOf = (html: string, kind: "full" | "model") => html.replace(new RegExp(`<(span|tr) class="${kind === "full" ? "model" : "full"}"[^>]*>[\\s\\S]*?</\\1>`, "g"), "");

function articleTable(html: string, heading: string): { full: Array<[string, string]>; model: Array<[string, string]> } {
  const table = new RegExp(`<th>${heading}</th>[\\s\\S]*?<tbody>([\\s\\S]*?)</tbody>`).exec(html);
  assert.ok(table, `grouping-level.html has no ${heading} table`);
  const rows = [...table[1].matchAll(/<tr[^>]*><td>([^<]+)<\/td><td class="num">([^<]+)<\/td><td class="num">([^<]+)<\/td><\/tr>/g)];
  return {
    full: rows.map((row) => [row[1], row[2]]),
    model: rows.filter((row) => row[3] !== "no line").map((row) => [row[1], row[3]]),
  };
}

const articleRows = (grouping: Grouping): Array<[string, string]> => [
  ["Prior sales", whole(grouping.prior)],
  // The article writes +0 in its zero row.
  ...grouping.steps.map(({ key, value }): [string, string] => [ARTICLE_STEP[key], value === 0 ? "+0" : pageAmount(value)]),
  ["Current sales", whole(grouping.current)],
];

test("the home page chart, table and grouping article show the engine's sample bridges", async () => {
  const html = readPage("index.html");
  const article = readPage("grouping-level.html");
  const groupings = await sampleGroupings(null, async (query, config) => {
    const { buckets } = await priceDistribution(query, config);
    const shares = [...html.matchAll(/<i aria-hidden="true" style="--share: ([\d.]+%)"><\/i>([\d.]+%)<\/dd>/g)];
    assert.deepEqual(shares.map((share) => share[2]), buckets.map((bucket) => percent(bucket.share)), "index.html price change shares differ from the engine's");
    assert.deepEqual(shares.map((share) => share[1]), shares.map((share) => share[2]), "a price change bar is not as long as the share beside it");
    const up = buckets.slice(5).reduce((sum, bucket) => sum + bucket.share, 0);
    assert.ok(html.includes(`Prices rose by more than 0.5% on ${percent(up)} of matched sales.`), `index.html does not say prices rose on ${percent(up)} of matched sales`);

    const gaps = await priceGaps(query, config);
    const share = gaps.belowPeerSales / gaps.comparedSales;
    for (const text of [
      `<strong>${percent(share)}</strong> of sales compared`,
      `In 2026, <b>${whole(gaps.belowPeerSales)}</b> of <b>${whole(gaps.comparedSales)}</b> in sales`,
      `would add <b>${whole(gaps.totalOpportunity)}</b>`,
    ]) assert.ok(html.includes(text), `index.html price gaps do not say "${text}"`);
    const gauge = Number(/<div class="gauge" aria-hidden="true"><i style="width: ([\d.]+)%">/.exec(html)?.[1]);
    assert.ok(Math.abs(gauge - share * 100) < 0.001, `index.html price gap bar is ${gauge}% wide but the share is ${share * 100}%`);
  });

  const picked = [...html.matchAll(/<\/span><strong>([^<]+)<\/strong><\/label>/g)].map((match) => match[1]);
  for (const [index, kind] of (["full", "model"] as const).entries()) {
    const { prior, current, change, steps } = groupings[kind];
    assert.equal(steps.reduce((sum, step) => sum + step.value, 0), change, `the ${kind} steps do not add to the change`);
    assert.equal(change, 12_541_278, "the sample's change in sales moved: every figure on the home page needs a new look");
    assert.equal(picked[index], pageAmount(steps[0].value), `the switch shows ${picked[index]} as the ${kind} price step`);

    const { bars, ticks } = barsOf(html, kind);
    const all = [...steps.map(({ key, value }) => ({ label: HOME_STEP[key], value })), { label: "Change", value: change }];
    assert.deepEqual(
      bars.map(({ label, short, exact }) => ({ label, short, exact })),
      all.map(({ label, value }) => ({ label, short: pageShort(value), exact: value === 0 ? "0" : pageAmount(value) })),
      `index.html ${kind} chart does not show the engine's steps in the tool's order`,
    );
    for (const [at, label] of ticks) assert.ok(Math.abs(at - ((label === "0" ? 0 : parseInt(label, 10) * 1e6) / CHART_TOP) * 100) < 0.001, `the ${kind} chart's ${label} line sits at ${at}%`);

    const side = sideOf(html, kind);
    const ledger = [...side.matchAll(/<tr[^>]*><th scope="row">([^<]+)<\/th><td>[^<]+<\/td><td>(?:<span[^>]*>)?([^<]+)(?:<\/span>)?<\/td><\/tr>/g)].map((row) => [row[1], row[2]]);
    assert.deepEqual(
      ledger,
      [["2025", whole(prior)], ...all.slice(0, -1).map(({ label, value }) => [label, value === 0 ? "0" : pageAmount(value)]), ["2026", whole(current)]],
      `index.html ${kind} table does not show the engine's steps`,
    );
    const rows = ledger.map((row) => amountOf(row[1]));
    assert.equal(rows.slice(0, -1).reduce((sum, value) => sum + value, 0), rows.at(-1), `the ${kind} table does not add from starting sales to ending sales`);

    // Each bar is drawn from the amount the table prints for that step, and starts where the last one ended.
    let from = 0;
    for (const bar of bars.slice(0, -1)) {
      const value = amountOf(ledger.find((row) => row[0] === bar.label)?.[1] ?? "");
      const to = from + value;
      const drawn = { lo: Math.min(from, to), hi: Math.max(from, to), span: Math.abs(value), to };
      for (const [edge, at] of Object.entries(drawn) as Array<[keyof typeof drawn, number]>) {
        assert.ok(Math.abs(bar[edge] - (at / CHART_TOP) * 100) < 0.001, `the ${kind} chart's ${bar.label} bar has --${edge} ${bar[edge]}% where its amount gives ${(at / CHART_TOP) * 100}%`);
      }
      from = to;
    }
    const total = bars[bars.length - 1];
    assert.ok(total.lo === 0 && Math.abs(total.hi - (change / CHART_TOP) * 100) < 0.001 && total.span === total.hi, `the ${kind} chart's Change bar does not run from 0 to the change`);

    assert.deepEqual(articleTable(article, "One million sales lines")[kind], articleRows(groupings[kind]), `grouping-level.html shows other ${kind} figures for the same sample`);
  }
  const { prior, change } = groupings.full;
  assert.ok(html.includes(`<strong>${pageAmount(change)} <small>(${signedPercent(change / prior)})</small></strong>`), "index.html does not show the change and its share of 2025 above the chart");
});

test("the grouping article's three million line table shows the engine's figures", async () => {
  const groupings = await sampleGroupings("3000000");
  const table = articleTable(readPage("grouping-level.html"), "Three million sales lines");
  for (const kind of ["full", "model"] as const) assert.deepEqual(table[kind], articleRows(groupings[kind]), `the ${kind} column differs from the engine`);
});

test("the method page fallback example states the engine's figures", async () => {
  const query = await openDatabase();
  await query(`CREATE TABLE t AS SELECT * FROM (VALUES
    ('p0', 'D-100', 'basic', 10, 100.0), ('p0', 'D-200', 'basic', 10, 200.0),
    ('p1', 'D-100', 'basic', 10, 100.0), ('p1', 'D-200', 'basic', 10, 200.0),
    ('p1', 'D-200', 'premium', 4, 200.0)
  ) v(period, design, finish, units, sales)`);
  const result = await runBridge(query, {
    table: "t",
    periodColumn: "period",
    prior: "p0",
    current: "p1",
    unitsColumn: "units",
    salesColumn: "sales",
    levels: [
      { name: "Design", columns: ["design"] },
      { name: "Finish", columns: ["finish"] },
    ],
  });
  const [prior] = await query(`SELECT sum(units) AS units FROM t WHERE period = 'p0'`);
  const priorAverage = result.priorSales / Number(prior.units);
  const effect = (key: string): number => {
    const found = result.effects.find((candidate) => candidate.key === key);
    assert.ok(found, `the example bridge has no ${key} effect`);
    return found.value;
  };
  const volume = effect("volume");
  const modelMix = effect("mix_1");
  assert.equal(priorAverage, 15, "the fallback example's rows no longer average 15 last year");
  assert.equal(volume, 60, "the fallback example's rows no longer give volume 60");
  assert.equal(modelMix, 20, "the fallback example's rows no longer give model mix 20");

  const html = readPage("method.html");
  const section = /<h2>Worked example, fallback<\/h2>([\s\S]*?)<h2/.exec(html);
  assert.ok(section, "method.html has no Worked example, fallback heading: restore it");
  const text = textOf(section[1]);
  assert.ok(
    text.includes("the overall prior average price is 15"),
    "the fallback example does not state the overall prior average price: state 15",
  );
  assert.ok(
    text.includes(`Its 4 units add 4 × ${priorAverage} = ${volume} to volume`),
    `the fallback example does not put ${volume} in volume: the 4 new units are valued at the overall prior average`,
  );
  assert.ok(
    text.includes(`the model mix adds 4 × (20 − 15) = ${modelMix}`),
    `the fallback example does not put ${modelMix} in the model mix: value MD2's average 20 against the overall average`,
  );
  assert.ok(
    text.includes("the finish mix adds 0"),
    "the fallback example does not say its finish mix is 0: MD2's average price equals its basic price",
  );
  assert.ok(
    !text.includes("4 × 20 = 80 to volume"),
    "the fallback example still counts the 80 as volume: the 80 is 60 volume plus 20 model mix",
  );
});

test("the PVM analysis page links the grouping level from the grouping item", () => {
  const html = readPage("price-volume-mix-analysis.html");
  const item = /Products built from options need more than one level\. ([\s\S]*?)<\/li>/.exec(html);
  assert.ok(item, "price-volume-mix-analysis.html has no grouping item: restore the sentence about products built from options");
  assert.equal(
    collapseSpaces(item[1]),
    '<a class="line" href="/grouping-level.html">Why the grouping level changes the price effect</a> <a class="line" href="/method.html">How PVM Bridge handles this</a>',
    "the grouping item does not link the grouping level before the method page: restore both links in that order",
  );
});

test("the calculator describes a free browser application at its canonical address", () => {
  const html = readPage("app/index.html");
  const schema = /<script type="application\/ld\+json">(.+?)<\/script>/.exec(html);
  assert.ok(schema);
  const app = JSON.parse(schema[1]);
  assert.equal(app["@type"], "WebApplication");
  assert.equal(app.url, ORIGIN + "/app/");
  assert.equal(app.description, APP_DESCRIPTION);
  assert.equal(app.offers.price, 0);
  assert.equal(app.isAccessibleForFree, true);
});

test("the Excel example contains live formulas and matches the two-product bridge", async () => {
  const { default: ExcelJS } = await import("exceljs");
  const workbook = new ExcelJS.Workbook();
  const file = "price-volume-mix-example.xlsx";
  assert.ok(readPage("price-volume-mix-analysis.html").includes(`href="/${file}" download`));
  await workbook.xlsx.readFile(fileURLToPath(new URL("../public/" + file, import.meta.url)));
  const sheet = workbook.worksheets[0];
  const rows = ["B12", "B13", "B14", "B15", "B16", "B17", "B18"].map((address) => sheet.getCell(address));
  assert.ok(rows.every((cell) => cell.formula));
  assert.deepEqual(rows.map((cell) => cell.result), [300, 10, 150, 50, 510, 210, 0]);
});
