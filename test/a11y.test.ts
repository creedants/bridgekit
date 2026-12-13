import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { transformSync } from "esbuild";
import type { BridgeConfig, Query } from "../src/engine.ts";
import { createConnectionQueue, statementStartsTurn } from "../src/app/connectionQueue.ts";
import { openDatabase } from "../src/duckdb.ts";
import type { Run } from "../src/app/Results.tsx";

// The page database needs a browser and wasm bundles, and the results view draws
// its charts on a canvas. Both are replaced here so the real App can mount in Node.
const FAKE_DATABASE_MODULE = `
export const PARQUET_REFUSAL = "Parquet files are not supported. Save the file as CSV or Excel and try again.";
export function openBrowserDatabase() { return Promise.resolve(globalThis.__bridgekitDatabase); }
export async function dateOrderNote() { return null; }
`;

const LAZY_CHUNK_URL = new URL("../src/app/lazyChunk.ts", import.meta.url).href;
const FAKE_LAZY_CHUNK_MODULE = `
export * from ${JSON.stringify(LAZY_CHUNK_URL)};
export function scheduleSpeculative() { return () => {}; }
`;

const FAKE_WATERFALL_MODULE = `
export function Waterfall() { return null; }
export function Legend() { return null; }
`;

const FAKE_SMALL_BRIDGES_MODULE = `
export function SmallBridges() { return null; }
export function splitPicture() { return null; }
`;

const FAKE_USE_CONFIG_MODULE = `
export function useCommentaryOffer() { return "hidden"; }
`;

// The workspace panel's account calls reach the Worker; the test answers them so the
// real panel renders its saved setups without a network.
const FAKE_ACCOUNT_MODULE = `
const api = () => globalThis.__bridgekitAccount;
export function getConfig() { return Promise.resolve(api().config); }
export function getUser() { return Promise.resolve(api().user); }
export function listWorkspaces() { return Promise.resolve(api().workspaces); }
export function preferredWorkspace(list, prefer, current) {
  if (prefer && list.some((w) => w.id === prefer)) return prefer;
  if (current && list.some((w) => w.id === current)) return current;
  return list[0]?.id ?? "";
}
export function useCheckoutReturn() { return { returning: undefined, sentence: "" }; }
export function getPlan() { return Promise.resolve(api().plan); }
export function listBridges() { return Promise.resolve([]); }
export function listSetups() { return Promise.resolve(api().setups); }
export function billingView() { return { pro: "", paused: "", manage: false, subscribe: false, canManage: true }; }
export function acceptInvitation() { return Promise.resolve(); }
export function signOut() { return Promise.resolve(); }
export function createWorkspace() { return Promise.resolve({ id: "w1" }); }
export function openPortal() { return Promise.resolve({ portalUrl: "" }); }
export function checkout() { return Promise.resolve({ checkoutUrl: "" }); }
export function rememberCheckoutWorkspace() {}
export function deleteSaved() { return Promise.resolve(); }
export function saveSetup() { return Promise.resolve(); }
export function saveBridge() { return Promise.resolve(); }
export function getMembers() { return Promise.resolve({ members: [], invitations: [] }); }
export function removeMember() { return Promise.resolve(); }
export function invite() { return Promise.resolve(); }
export function emailSignIn() { return Promise.resolve(); }
export function providerSignIn() { return Promise.resolve(); }
export function deleteAccount() { return Promise.resolve(); }
`;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.includes("?url")) {
      return { url: 'data:text/javascript,export default "stub"', shortCircuit: true };
    }
    if (specifier === "./db.ts" && context.parentURL?.includes("/src/app/")) {
      return { url: `data:text/javascript,${encodeURIComponent(FAKE_DATABASE_MODULE)}`, shortCircuit: true };
    }
    if (specifier === "./lazyChunk.ts" && context.parentURL?.includes("/src/app/App.tsx")) {
      return { url: `data:text/javascript,${encodeURIComponent(FAKE_LAZY_CHUNK_MODULE)}`, shortCircuit: true };
    }
    if (specifier === "./account.ts" && context.parentURL?.includes("/src/app/Workspace.tsx")) {
      return { url: `data:text/javascript,${encodeURIComponent(FAKE_ACCOUNT_MODULE)}`, shortCircuit: true };
    }
    if (specifier === "./Waterfall.tsx") {
      return { url: `data:text/javascript,${encodeURIComponent(FAKE_WATERFALL_MODULE)}`, shortCircuit: true };
    }
    if (specifier === "./SmallBridges.tsx") {
      return { url: `data:text/javascript,${encodeURIComponent(FAKE_SMALL_BRIDGES_MODULE)}`, shortCircuit: true };
    }
    if (specifier === "../useConfig.ts" && context.parentURL?.endsWith("/src/app/results/Summary.tsx")) {
      return { url: `data:text/javascript,${encodeURIComponent(FAKE_USE_CONFIG_MODULE)}`, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.includes(".tsx")) {
      const file = new URL(url);
      const source = readFileSync(file.pathname, "utf8");
      const { code } = transformSync(source, {
        loader: "tsx",
        format: "esm",
        jsx: "automatic",
        // The plain page is the free build. One import adds the workspaces switch,
        // so its panel can be mounted without changing what every other test sees.
        define: {
          "import.meta.env": file.searchParams.has("workspaces") ? '{"VITE_WORKSPACES":"1"}' : "{}",
        },
      });
      return { format: "module", source: code, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

type HarnessListener = (event: Record<string, unknown>) => void;

class HarnessNode {
  nodeType: number;
  nodeName: string;
  childNodes: HarnessNode[] = [];
  parentNode: HarnessNode | null = null;
  private listeners = new Map<string, Set<HarnessListener>>();

  constructor(nodeType: number, nodeName: string) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
  }

  get firstChild(): HarnessNode | null {
    return this.childNodes[0] ?? null;
  }

  get lastChild(): HarnessNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }

  get nextSibling(): HarnessNode | null {
    if (!this.parentNode) return null;
    const at = this.parentNode.childNodes.indexOf(this);
    return this.parentNode.childNodes[at + 1] ?? null;
  }

  get previousSibling(): HarnessNode | null {
    if (!this.parentNode) return null;
    const at = this.parentNode.childNodes.indexOf(this);
    return at > 0 ? this.parentNode.childNodes[at - 1] : null;
  }

  appendChild(child: HarnessNode): HarnessNode {
    return this.insertBefore(child, null);
  }

  insertBefore(child: HarnessNode, before: HarnessNode | null): HarnessNode {
    if (child.parentNode) child.parentNode.removeChild(child);
    const at = before === null ? -1 : this.childNodes.indexOf(before);
    this.childNodes.splice(at === -1 ? this.childNodes.length : at, 0, child);
    child.parentNode = this;
    return child;
  }

  removeChild(child: HarnessNode): HarnessNode {
    const at = this.childNodes.indexOf(child);
    if (at >= 0) {
      this.childNodes.splice(at, 1);
      child.parentNode = null;
    }
    return child;
  }

  addEventListener(type: string, listener: HarnessListener): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, listener: HarnessListener): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatchEvent(event: Record<string, unknown>): boolean {
    event.target = event.target ?? this;
    for (const listener of this.listeners.get(String(event.type)) ?? []) listener.call(this, event);
    if (event.bubbles && this.parentNode) return this.parentNode.dispatchEvent(event);
    return true;
  }
}

class HarnessText extends HarnessNode {
  data: string;

  constructor(data: string) {
    super(3, "#text");
    this.data = String(data);
  }

  get nodeValue(): string {
    return this.data;
  }

  set nodeValue(value: string) {
    this.data = String(value);
  }

  get textContent(): string {
    return this.data;
  }
}

class HarnessElement extends HarnessNode {
  tagName: string;
  localName: string;
  attributes = new Map<string, string>();
  style: Record<string, unknown> = {
    setProperty() {},
    removeProperty() {},
  };
  ownValue = "";
  ownSelected = false;
  checked = false;
  disabled = false;
  type = "";
  tabIndex = -1;

  constructor(tagName: string) {
    super(1, String(tagName).toUpperCase());
    this.tagName = this.nodeName;
    this.localName = String(tagName).toLowerCase();
  }

  get namespaceURI(): string {
    return "http://www.w3.org/1999/xhtml";
  }

  get classList() {
    const names = (this.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
    return {
      contains: (name: string) => names.includes(name),
      add: () => {},
      remove: () => {},
    };
  }

  get value(): string {
    if (this.localName === "select") {
      const chosen = harnessNodes(this, "OPTION").find((option) => option.ownSelected);
      return chosen ? chosen.value : this.ownValue;
    }
    if (this.localName === "option") return this.getAttribute("value") ?? this.textContent;
    return this.ownValue;
  }

  set value(next: string) {
    this.ownValue = String(next);
    if (this.localName === "select") {
      for (const option of harnessNodes(this, "OPTION")) option.selected = option.value === this.ownValue;
    }
  }

  get selected(): boolean {
    return this.ownSelected;
  }

  set selected(next: boolean) {
    this.ownSelected = Boolean(next);
    if (!this.ownSelected || !this.parentNode) return;
    for (const sibling of this.parentNode.childNodes) {
      if (sibling !== this && sibling instanceof HarnessElement) sibling.ownSelected = false;
    }
  }

  get options(): HarnessElement[] {
    return harnessNodes(this, "OPTION");
  }

  get ownerDocument(): HarnessDocument {
    return harnessDocument;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(String(name), String(value));
  }

  setAttributeNS(_namespace: string, name: string, value: string): void {
    this.setAttribute(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(String(name)) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(String(name));
  }

  removeAttribute(name: string): void {
    this.attributes.delete(String(name));
  }

  get textContent(): string {
    return this.childNodes.map((child) => (child as HarnessElement).textContent ?? "").join("");
  }

  set textContent(value: string) {
    this.childNodes = [];
    if (value !== "" && value != null) this.appendChild(new HarnessText(value));
  }

  closest(): null {
    return null;
  }

  focus(_options?: unknown): void {
    harnessDocument.activeElement = this;
  }

  blur(): void {
    if (harnessDocument.activeElement === this) harnessDocument.activeElement = harnessDocument.body;
  }

  scrollIntoView(_options?: unknown): void {}

  getBoundingClientRect() {
    return { x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 };
  }

  querySelector(selector: string): HarnessElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector: string): HarnessElement[] {
    return walk(this, []).filter((node) => node !== this && matchesSelector(node, selector));
  }
}

type HarnessDocument = HarnessElement & {
  createElement(tag: string): HarnessElement;
  createElementNS(namespace: string, tag: string): HarnessElement;
  createTextNode(text: string): HarnessText;
  createComment(text: string): HarnessText;
  documentElement: HarnessElement;
  body: HarnessElement;
  head: HarnessElement;
  activeElement: HarnessElement;
  HTMLIFrameElement: unknown;
  readyState: string;
};

let harnessDocument: HarnessDocument;

interface FrameHolder {
  frames: Map<number, (time: number) => void>;
  next: number;
}

let heldFrames: FrameHolder | null = null;

function requestFrame(work: (time: number) => void): number {
  if (heldFrames) {
    const id = heldFrames.next++;
    heldFrames.frames.set(id, work);
    return id;
  }
  return globalThis.setTimeout(() => work(0), 0) as unknown as number;
}

function cancelFrame(id: number): void {
  if (heldFrames) {
    heldFrames.frames.delete(id);
    return;
  }
  globalThis.clearTimeout(id);
}

function holdFrames(): FrameHolder {
  heldFrames = { frames: new Map(), next: 1 };
  return heldFrames;
}

function releaseFrames(): void {
  const holder = heldFrames;
  heldFrames = null;
  for (const work of holder?.frames.values() ?? []) globalThis.setTimeout(() => work(0), 0);
}

function installHarnessDom(): HarnessDocument {
  const existing = (globalThis as unknown as { document?: HarnessDocument }).document;
  if (existing && (existing as unknown as { body?: unknown }).body) return existing;
  const doc = new HarnessElement("#document") as unknown as HarnessDocument;
  (doc as unknown as { nodeType: number }).nodeType = 9;
  doc.readyState = "complete";
  doc.createElement = (tag: string) => new HarnessElement(tag);
  doc.createElementNS = (_namespace: string, tag: string) => new HarnessElement(tag);
  doc.createTextNode = (text: string) => new HarnessText(text);
  doc.createComment = (text: string) => new HarnessText(text);
  doc.documentElement = new HarnessElement("html");
  doc.head = new HarnessElement("head");
  doc.body = new HarnessElement("body");
  doc.activeElement = doc.body;
  doc.HTMLIFrameElement = class extends HarnessElement {};
  // React looks for this before it listens to typing.
  (doc as unknown as { oninput: null }).oninput = null;
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);
  (doc as unknown as HarnessNode).appendChild(doc.documentElement);
  const windowListeners = new Map<string, Set<HarnessListener>>();
  const view: Record<string, unknown> = {
    document: doc,
    location: { href: "http://127.0.0.1:8790/app/", pathname: "/app/", search: "" },
    navigator: { userAgent: "node" },
    Event: class {
      type: string;
      constructor(type: string, init: Record<string, unknown> = {}) {
        this.type = type;
        Object.assign(this, init);
      }
    },
    Node: HarnessNode,
    Element: HarnessElement,
    HTMLElement: HarnessElement,
    HTMLIFrameElement: doc.HTMLIFrameElement,
    MutationObserver: class {
      observe() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    },
    addEventListener(type: string, listener: HarnessListener) {
      const set = windowListeners.get(type) ?? new Set();
      set.add(listener);
      windowListeners.set(type, set);
    },
    removeEventListener(type: string, listener: HarnessListener) {
      windowListeners.get(type)?.delete(listener);
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    requestAnimationFrame: requestFrame,
    cancelAnimationFrame: cancelFrame,
    matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
    confirm: () => true,
    performance: globalThis.performance,
  };
  const dispatch = (type: string, event: Record<string, unknown>) => {
    event.target = event.target ?? doc.body;
    for (const listener of windowListeners.get(type) ?? []) listener.call(view, event);
  };
  view.dispatch = dispatch;
  const globals = globalThis as unknown as Record<string, unknown>;
  globals.window = view;
  globals.document = doc;
  globals.location = view.location;
  globals.history = {
    state: null,
    replaceState(_state: unknown, _title: string, url: string) {
      const next = new URL(String(url), "http://127.0.0.1:8790");
      const location = view.location as { href: string; pathname: string; search: string };
      location.href = next.href;
      location.pathname = next.pathname;
      location.search = next.search;
    },
  };
  globals.Node = HarnessNode;
  globals.Element = HarnessElement;
  globals.HTMLElement = HarnessElement;
  globals.HTMLIFrameElement = doc.HTMLIFrameElement;
  globals.Event = view.Event;
  globals.MutationObserver = view.MutationObserver;
  globals.requestAnimationFrame = requestFrame;
  globals.cancelAnimationFrame = cancelFrame;
  globals.matchMedia = view.matchMedia;
  globals.confirm = view.confirm;
  globals.IS_REACT_ACT_ENVIRONMENT = true;
  globals.__harnessDispatch = dispatch;
  harnessDocument = doc;
  return doc;
}

function walk(node: HarnessNode, found: HarnessElement[] = []): HarnessElement[] {
  if (node instanceof HarnessElement) found.push(node);
  for (const child of node.childNodes) walk(child, found);
  return found;
}

function harnessNodes(node: HarnessNode, name: string): HarnessElement[] {
  return walk(node).filter((element) => element.nodeName === name);
}

function harnessByClass(node: HarnessNode, name: string): HarnessElement[] {
  return walk(node).filter((element) => element.classList.contains(name));
}

function matchesSelector(element: HarnessElement, selector: string): boolean {
  const attribute = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(selector);
  if (attribute) {
    const value = element.getAttribute(attribute[1]);
    return attribute[2] === undefined ? value !== null : value === attribute[2];
  }
  const id = /^#(.+)$/.exec(selector);
  if (id) return element.getAttribute("id") === id[1];
  const combined = /^([a-z0-9-]+)\.([\w-]+)$/i.exec(selector);
  if (combined) {
    return element.localName === combined[1].toLowerCase() && element.classList.contains(combined[2]);
  }
  if (selector.startsWith(".")) return element.classList.contains(selector.slice(1));
  return element.localName === selector.toLowerCase();
}

/** One async DuckDB per test, with statements queued the way the page queues them. */
function queued(raw: Query): Query {
  const statements = createConnectionQueue();
  return (sql) => (statementStartsTurn(sql) ? statements.turn(() => raw(sql)) : statements.schedule(() => raw(sql)));
}

interface HarnessDatabase {
  query: Query;
  loadFile(file: unknown, table: string): Promise<number>;
}

function sqlText(cell: string): string {
  return cell === "" ? "NULL" : `'${cell.replaceAll("'", "''")}'`;
}

/** Stands in for db.ts's file reader: the pasted cells become the loaded table. */
function harnessDatabase(query: Query): HarnessDatabase {
  return {
    query,
    async loadFile(file: unknown, table: string) {
      const text = await (file as { text(): Promise<string> }).text();
      const lines = text.split(/\r?\n/).filter((line) => line.trim() !== "");
      const [header, ...rows] = lines;
      assert.ok(header, "the pasted text has a header row");
      const cut = header.includes("\t") ? "\t" : ",";
      const names = header.split(cut).map((name) => `"${name.replaceAll('"', '""')}"`);
      const values = rows.map((row) => `(${row.split(cut).map(sqlText).join(", ")})`);
      await query(
        `CREATE OR REPLACE TABLE "${table}" AS SELECT * FROM (VALUES ${values.join(", ")}) AS t(${names.join(", ")})`,
      );
      return 0;
    },
  };
}

interface Mounted {
  React: typeof import("react");
  container: HarnessElement;
  flush: () => Promise<void>;
  until: (check: () => boolean, what: string) => Promise<void>;
  dispatchPaste: (text: string) => Promise<void>;
  unmount: () => Promise<void>;
}

/** The flush and wait helpers a mounted tree needs, shared by the app and the single-panel mounts. */
function harnessRoot(React: typeof import("react"), container: HarnessElement) {
  const flush = async () => {
    for (let i = 0; i < 8; i += 1) await React.act(async () => {});
  };
  // A clock, not a turn count: under the full suite DuckDB answers the filter's values far slower than alone.
  const until = async (check: () => boolean, what: string) => {
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      if (check()) return;
      await React.act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }
    throw new Error(`timed out waiting for ${what}: ${walk(container).map((node) => node.textContent).join(" ").slice(0, 400)}`);
  };
  return { flush, until };
}

async function mountApp(search: string, query: Query, options: { workspaces?: boolean } = {}): Promise<Mounted> {
  const doc = installHarnessDom();
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const location = (globalThis as unknown as { location: { href: string; pathname: string; search: string } }).location;
  location.search = search;
  location.href = `http://127.0.0.1:8790/app/${search}`;
  location.pathname = "/app/";
  (globalThis as unknown as { __bridgekitDatabase: HarnessDatabase }).__bridgekitDatabase = harnessDatabase(query);
  // A non-literal specifier keeps the workspace build out of the type checker's module graph.
  const appUrl = options.workspaces ? "../src/app/App.tsx?workspaces=1" : "../src/app/App.tsx";
  const { App } = (await import(appUrl)) as typeof import("../src/app/App.tsx");
  const container = doc.createElement("div");
  doc.body.appendChild(container as unknown as HarnessNode);
  const root = createRoot(container as unknown as Element);
  const { flush, until } = harnessRoot(React, container);
  await React.act(async () => {
    root.render(React.createElement(App));
  });
  await flush();
  return {
    React,
    container,
    flush,
    until,
    dispatchPaste: async (text: string) => {
      await React.act(async () => {
        const dispatch = (globalThis as unknown as { __harnessDispatch: (type: string, event: Record<string, unknown>) => void }).__harnessDispatch;
        dispatch("paste", {
          clipboardData: { getData: () => text },
          preventDefault() {},
          target: doc.body,
        });
      });
      await flush();
    },
    unmount: async () => {
      await React.act(async () => {
        root.unmount();
      });
      doc.body.removeChild(container as unknown as HarnessNode);
    },
  };
}

/** Mounts one component in its own container, for a panel whose query the test controls. */
async function mountPanel(element: import("react").ReactElement): Promise<Mounted> {
  const doc = installHarnessDom();
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const container = doc.createElement("div");
  doc.body.appendChild(container as unknown as HarnessNode);
  const root = createRoot(container as unknown as Element);
  const { flush, until } = harnessRoot(React, container);
  await React.act(async () => {
    root.render(element);
  });
  await flush();
  return {
    React,
    container,
    flush,
    until,
    dispatchPaste: async () => {},
    unmount: async () => {
      await React.act(async () => {
        root.unmount();
      });
      doc.body.removeChild(container as unknown as HarnessNode);
    },
  };
}

function resultsHeading(container: HarnessElement): HarnessElement | undefined {
  return harnessNodes(container, "H1").find((node) => node.textContent === "Price-volume-mix bridge");
}

function politeRegion(container: HarnessElement): HarnessElement | undefined {
  return harnessNodes(container, "SPAN").find((node) => node.getAttribute("aria-live") === "polite");
}

function tabButtons(container: HarnessElement): HarnessElement[] {
  return harnessNodes(container, "BUTTON").filter((node) => node.getAttribute("role") === "tab");
}

function selectedTab(container: HarnessElement): HarnessElement | undefined {
  return tabButtons(container).find((node) => node.getAttribute("aria-selected") === "true");
}

/** The tab stop the strip gives a tab: React writes tabIndex as the tabindex attribute. */
function tabStop(node: HarnessElement): number {
  return Number(node.getAttribute("tabindex") ?? node.tabIndex);
}

function tabIndexZero(container: HarnessElement): HarnessElement[] {
  return tabButtons(container).filter((node) => tabStop(node) === 0);
}

const NATIVELY_FOCUSABLE = new Set(["BUTTON", "INPUT", "SELECT", "TEXTAREA"]);

/** An approximation of Chromium's Tab stops for a harness with no layout, so hidden elements still count. */
function isTabStop(element: HarnessElement): boolean {
  const index = element.getAttribute("tabindex");
  if (index !== null) return Number(index) >= 0;
  if (element.nodeName === "A") return element.hasAttribute("href");
  if (!NATIVELY_FOCUSABLE.has(element.nodeName)) return false;
  return !element.disabled && !element.hasAttribute("disabled");
}

/** The next element Tab lands on after `from`, in document order: the harness has no Tab navigation of its own. */
function nextTabStop(from: HarnessElement): HarnessElement | undefined {
  const order = walk(harnessDocument.documentElement);
  return order.slice(order.indexOf(from) + 1).find(isTabStop);
}

async function pressKey(mounted: Mounted, element: HarnessElement, key: string): Promise<Record<string, unknown>> {
  const event: Record<string, unknown> = {
    type: "keydown",
    key,
    bubbles: true,
    target: element,
    defaultPrevented: false,
    preventDefault() {
      (event as { defaultPrevented: boolean }).defaultPrevented = true;
    },
    stopPropagation() {},
  };
  await mounted.React.act(async () => {
    element.dispatchEvent(event);
  });
  await mounted.flush();
  return event;
}

async function waitForSampleRun(mounted: Mounted): Promise<void> {
  await mounted.until(() => resultsHeading(mounted.container) !== undefined && tabButtons(mounted.container).length > 0, "the results tabs");
}

test("A sample link's calculation puts focus on the results heading and announces the bridge", async () => {
  const raw = await openDatabase();
  const mounted = await mountApp("?sample=1000", queued(raw));
  try {
    await mounted.until(() => politeRegion(mounted.container)?.textContent === "Bridge calculated.", "the announcement");
    const heading = resultsHeading(mounted.container);
    assert.ok(heading, "the results heading is rendered");
    assert.equal(
      harnessDocument.activeElement,
      heading,
      "focus is on the heading whose text is Price-volume-mix bridge",
    );
  } finally {
    await mounted.unmount();
  }
});

test("the results tabs move and select with the arrow, Home and End keys", async () => {
  const raw = await openDatabase();
  const mounted = await mountApp("?sample=1000", queued(raw));
  try {
    await waitForSampleRun(mounted);
    const bridge = tabButtons(mounted.container).find((node) => node.textContent === "Bridge");
    assert.ok(bridge, "the Bridge tab is rendered");
    assert.equal(tabStop(bridge), 0, "the selected tab is the one tab stop");
    bridge.focus();

    const moved = (label: (text: string) => boolean) => {
      const selected = selectedTab(mounted.container);
      assert.ok(selected, "one tab is selected");
      assert.ok(label(selected.textContent), `the selected tab is ${selected.textContent}`);
      assert.equal(harnessDocument.activeElement, selected, "focus moves with the selection");
      const stops = tabIndexZero(mounted.container);
      assert.equal(stops.length, 1, "exactly one tab has tabIndex 0");
      assert.equal(stops[0], selected, "the tabIndex 0 tab is the selected one");
      return selected;
    };

    let event = await pressKey(mounted, bridge, "ArrowRight");
    assert.equal(event.defaultPrevented, true, "the arrow key does not scroll the page");
    moved((text) => text === "Movers");

    await pressKey(mounted, harnessDocument.activeElement, "End");
    moved((text) => text.startsWith("Data check"));

    await pressKey(mounted, harnessDocument.activeElement, "ArrowRight");
    moved((text) => text === "Bridge");

    await pressKey(mounted, harnessDocument.activeElement, "ArrowLeft");
    moved((text) => text.startsWith("Data check"));

    await pressKey(mounted, harnessDocument.activeElement, "Home");
    moved((text) => text === "Bridge");

    event = await pressKey(mounted, harnessDocument.activeElement, "Tab");
    assert.equal(event.defaultPrevented, false, "a key the strip ignores is left alone");
  } finally {
    await mounted.unmount();
  }
});

test("Right Arrow, Home, End and a click bring the whole selected tab into view once its bolder label is drawn", async () => {
  const raw = await openDatabase();
  const mounted = await mountApp("?sample=1000", queued(raw));
  const scrolls: { label: string; selected: string | null; focused: boolean; options: unknown }[] = [];
  const scrollIntoView = HarnessElement.prototype.scrollIntoView;
  HarnessElement.prototype.scrollIntoView = function (this: HarnessElement, options?: unknown): void {
    if (this.getAttribute("role") !== "tab") return;
    scrolls.push({
      label: this.textContent,
      selected: this.getAttribute("aria-selected"),
      focused: harnessDocument.activeElement === this,
      options,
    });
  };
  try {
    await waitForSampleRun(mounted);
    const tabs = tabButtons(mounted.container);
    const last = tabs[tabs.length - 1].textContent;
    tabs[0].focus();
    assert.deepEqual(scrolls, [], "a result opens without moving its tabs");

    const brought = (how: string, label: string) => {
      const inView = { label, selected: "true", focused: true, options: { inline: "nearest", block: "nearest", behavior: "instant" } };
      assert.deepEqual(scrolls.splice(0), [inView], `${how} brings the ${label} tab into view`);
    };
    for (const tab of tabs.slice(1)) {
      await pressKey(mounted, harnessDocument.activeElement, "ArrowRight");
      brought("Right Arrow", tab.textContent);
    }
    await pressKey(mounted, harnessDocument.activeElement, "Home");
    brought("Home", "Bridge");
    await pressKey(mounted, harnessDocument.activeElement, "End");
    brought("End", last);
    await selectResultsTab(mounted, "Price gaps");
    brought("a click", "Price gaps");
  } finally {
    HarnessElement.prototype.scrollIntoView = scrollIntoView;
    await mounted.unmount();
  }
});

test("Tab from a results tab moves into its panel, not past it", async () => {
  const raw = await openDatabase();
  const mounted = await mountApp("?sample=1000", queued(raw));
  try {
    await waitForSampleRun(mounted);
    const bridge = tabButtons(mounted.container).find((node) => node.textContent === "Bridge");
    assert.ok(bridge, "the Bridge tab is rendered");
    bridge.focus();

    const selectByArrows = async (key: string): Promise<HarnessElement> => {
      const count = tabButtons(mounted.container).length;
      for (let step = 0; step < count; step += 1) {
        const selected = selectedTab(mounted.container);
        assert.ok(selected, "one tab is selected");
        if (selected.getAttribute("id")?.endsWith(`tab-${key}`)) return selected;
        assert.equal(harnessDocument.activeElement, selected, "the arrow is pressed on the focused tab");
        await pressKey(mounted, harnessDocument.activeElement, "ArrowRight");
      }
      assert.fail(`the ${key} tab never became selected`);
    };

    for (const [key, label] of [["trend", "Trend"], ["setup", "Setup check"], ["check", "Data check"]]) {
      const tab = await selectByArrows(key);
      assert.ok(tab.textContent?.startsWith(label), `the selected tab is ${label}, not ${tab.textContent}`);
      const panel = walk(mounted.container).find((node) => node.getAttribute("role") === "tabpanel");
      assert.ok(panel, "the results have a tab panel");
      const next = nextTabStop(tab);
      assert.ok(next, `Tab from the ${label} tab reaches a next stop`);
      assert.ok(
        walk(panel).includes(next),
        `Tab from the ${label} tab lands inside the panel, not past it, but it landed on ${next.nodeName} "${next.textContent}"`,
      );
    }
  } finally {
    await mounted.unmount();
  }
});

test("the Movers tab rounds each row once, so its whole parts add up to its whole Change", async () => {
  const config: BridgeConfig = {
    table: "t", periodColumn: "period", prior: "2025", current: "2026",
    unitsColumn: "units", salesColumn: "sales",
    levels: [{ name: "Product", columns: ["product"] }],
  };
  const rows = [
    { product: "P1", q0: 10, q1: 10, s0: 100.4, s1: 102.4, z0: 0, z1: 0, volume: 0.6, mix_1: 0.6, price: 0.8, new_config: 0, discontinued: 0, no_units: 0 },
  ];
  const query: Query = async () => rows;
  const React = await import("react");
  const { Movers } = await import("../src/app/results/Movers.tsx");
  const mounted = await mountPanel(
    React.createElement(Movers, { run: { config } as unknown as Run, query: () => Promise.resolve(query), sortBy: "change", onSortBy: () => {} }),
  );
  try {
    const text = (node: HarnessElement) => node.textContent ?? "";
    const tableRows = () =>
      harnessNodes(mounted.container, "TR")
        .map((row) => harnessNodes(row, "TD").map(text))
        .filter((cells) => cells.length > 0);
    await mounted.until(() => tableRows().length === 1, "the Movers row");
    const [row] = tableRows();
    const number = (cell: string) => Number(cell.replace("+", ""));
    const [prior, current, change, ...parts] = row.slice(1, 10).map(number);
    assert.equal(current - prior, change, `shown current ${row[2]} minus shown prior ${row[1]} is not the shown Change ${row[3]}`);
    assert.equal(
      parts.reduce((sum, part) => sum + part, 0),
      change,
      `the shown parts ${row.slice(4, 10).join(" ")} add up to ${parts.reduce((sum, part) => sum + part, 0)}, not the shown Change ${row[3]}`,
    );
  } finally {
    await mounted.unmount();
  }
});

test("every results tab names the one panel, and the panel names the selected tab", async () => {
  const raw = await openDatabase();
  const mounted = await mountApp("?sample=1000", queued(raw));
  try {
    await waitForSampleRun(mounted);
    const check = () => {
      const panels = walk(mounted.container).filter((node) => node.getAttribute("role") === "tabpanel");
      assert.equal(panels.length, 1, "the results have one tab panel");
      const [panel] = panels;
      const selected = selectedTab(mounted.container);
      assert.ok(selected, "one tab is selected");
      assert.equal(panel.getAttribute("aria-labelledby"), selected.getAttribute("id"), "the panel names the selected tab");
      for (const tab of tabButtons(mounted.container)) {
        const controls = tab.getAttribute("aria-controls");
        assert.ok(controls, `${tab.textContent} names its panel`);
        assert.equal(controls, panel.getAttribute("id"), `${tab.textContent} points at the one panel`);
      }
      return selected;
    };

    check();
    const bridge = selectedTab(mounted.container);
    assert.ok(bridge, "one tab is selected");
    assert.equal(bridge.textContent, "Bridge", "the run starts on the Bridge tab");
    bridge.focus();

    const moved = async (key: string, label: string) => {
      const before = selectedTab(mounted.container);
      assert.ok(before, "one tab is selected");
      assert.equal(harnessDocument.activeElement, before, "the key is pressed on the focused tab");
      await pressKey(mounted, harnessDocument.activeElement, key);
      const after = selectedTab(mounted.container);
      assert.ok(after, "one tab is selected");
      assert.ok(after.textContent?.startsWith(label), `${key} selects ${label}, not ${after.textContent}`);
      assert.notEqual(after, before, `${key} moves the selection`);
      check();
    };

    await moved("ArrowRight", "Movers");
    await moved("End", "Data check");
    await moved("Home", "Bridge");
  } finally {
    await mounted.unmount();
  }
});

const PANEL_FAILURE = "Could not calculate this view. Choose Calculate bridge again.";
const CHECKING_UNMATCHED = "Checking for configurations with no prior match…";
const NO_UNMATCHED = "Every current-period configuration had an exact match in the prior period.";

/** Clicks a results tab by its visible label. */
async function selectResultsTab(mounted: Mounted, label: string): Promise<void> {
  const tab = tabButtons(mounted.container).find((node) => node.textContent === label);
  assert.ok(tab, `the ${label} tab is rendered`);
  await mounted.React.act(async () => {
    tab.dispatchEvent({ type: "click", bubbles: true, target: tab, preventDefault() {}, stopPropagation() {} });
  });
  await mounted.flush();
}

/** The hint paragraphs inside the one results panel, joined, so a test can read what the panel says. */
function panelHints(container: HarnessElement): string {
  const panel = walk(container).find((node) => node.getAttribute("role") === "tabpanel");
  assert.ok(panel, "the results have a tab panel");
  return harnessByClass(panel, "hint").map((node) => node.textContent).join(" | ");
}

test("Unmatched says it is checking before its query resolves, and claims a match only after", async () => {
  const config: BridgeConfig = {
    table: "t", periodColumn: "period", prior: "p0", current: "p1",
    unitsColumn: "units", salesColumn: "sales",
    levels: [{ name: "Design", columns: ["design"] }, { name: "Finish", columns: ["finish"] }],
  };
  const run = { config } as unknown as Run;
  let release: (rows: Record<string, unknown>[]) => void = () => {};
  const answer = new Promise<Query>((resolve) => {
    release = (rows) => resolve((async () => rows) as unknown as Query);
  });
  const React = await import("react");
  const { Unmatched } = await import("../src/app/results/Unmatched.tsx");
  const mounted = await mountPanel(React.createElement(Unmatched, { run, query: () => answer }));
  try {
    const hints = () => harnessByClass(mounted.container, "hint").map((node) => node.textContent).join(" | ");
    assert.ok(hints().includes(CHECKING_UNMATCHED), `the panel says it is checking while the query runs, but says ${hints()}`);
    assert.ok(!hints().includes(NO_UNMATCHED), `the panel does not claim a match before the query resolves, but says ${hints()}`);
    await mounted.React.act(async () => {
      release([]);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await mounted.flush();
    assert.ok(hints().includes(NO_UNMATCHED), `the panel claims a match once the query resolves empty, but says ${hints()}`);
    assert.ok(!hints().includes(CHECKING_UNMATCHED), `the checking sentence clears once the query resolves, but says ${hints()}`);
  } finally {
    await mounted.unmount();
  }
});

test("the results tablist has the accessible name Result views", async () => {
  const raw = await openDatabase();
  const mounted = await mountApp("?sample=1000", queued(raw));
  try {
    await waitForSampleRun(mounted);
    const strip = walk(mounted.container).find((node) => node.getAttribute("role") === "tablist");
    assert.ok(strip, "the results have a tablist");
    assert.equal(strip.getAttribute("aria-label"), "Result views");
  } finally {
    await mounted.unmount();
  }
});

test("the Data check success line waits for the whole-row note query", async () => {
  const config: BridgeConfig = {
    table: "data", periodColumn: "period", prior: "2025", current: "2026",
    unitsColumn: "units", salesColumn: "sales",
    levels: [{ name: "Size", columns: ["size"] }],
  };
  const run = {
    config,
    check: {
      rows: 2, priorRows: 1, currentRows: 1, otherPeriodRows: 0, blankPeriodRows: 0,
      blankMeasureRows: 0, negativeUnitRows: 0, negativeSalesRows: 0, zeroUnitSalesRows: 0,
    },
    result: {
      priorSales: 100,
      currentSales: 120,
      effects: [],
      coverage: [{ level: 1, share: 1, label: "Exact", cells: 10, sales: 120 }],
    },
    tieOut: { prior: { period: "2025", inFile: 100, afterFilters: 100 }, current: { period: "2026", inFile: 120, afterFilters: 120 } },
    ms: 1,
    textColumns: ["size"],
    periods: ["2025", "2026"],
    description: [],
    setup: { periodColumn: "period", grain: "value", unitsColumn: "units", salesColumn: "sales", levels: [{ name: "Size", columns: ["size"] }], filters: [] },
    source: "sample",
    sample: true,
    formulaBlanks: 0,
    amounts: null,
  } as unknown as Run;
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const query: Query = async (sql) => {
    if (sql.includes("DESCRIBE")) {
      await gate;
      return [
        { column_name: "period", column_type: "VARCHAR" },
        { column_name: "units", column_type: "DOUBLE" },
        { column_name: "sales", column_type: "DOUBLE" },
      ];
    }
    if (sql.includes("judged")) return [{ n: 0, example: null }];
    return [];
  };
  const NO_ISSUES = "No issues found in the rows used.";
  const React = await import("react");
  const { Results } = await import("../src/app/Results.tsx");
  const mounted = await mountPanel(React.createElement(Results, { run, query: () => Promise.resolve(query) }));
  try {
    await selectResultsTab(mounted, "Data check");
    const success = () => harnessByClass(mounted.container, "ok").some((node) => node.textContent === NO_ISSUES);
    assert.ok(!success(), "the Data check does not say it found no issues before the whole-row note query answers");
    await mounted.React.act(async () => {
      release();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await mounted.until(success, "the Data check success line");
    assert.ok(success(), "the Data check says it found no issues once the whole-row note query answers");
  } finally {
    await mounted.unmount();
  }
});

test("a rejected panel query says the view could not be calculated", async () => {
  const raw = await openDatabase();
  const mounted = await mountApp("?sample=1000", queued(raw));
  try {
    await waitForSampleRun(mounted);
    // The panels under test read the calculated cells table, so dropping it makes their query reject.
    await raw("DROP TABLE bridge_cells");
    for (const label of ["Unmatched", "Price changes", "Movers"]) {
      await selectResultsTab(mounted, label);
      await mounted.until(() => panelHints(mounted.container).includes(PANEL_FAILURE), `the ${label} failure sentence`);
      assert.ok(panelHints(mounted.container).includes(PANEL_FAILURE), `the ${label} panel says the view could not be calculated`);
    }
  } finally {
    await mounted.unmount();
  }
});

test("the filter search box has a name of its own", async () => {
  const raw = await openDatabase();
  const mounted = await mountApp("?sample=1000", queued(raw));
  try {
    await waitForSampleRun(mounted);
    const add = harnessNodes(mounted.container, "SELECT").find((node) => node.getAttribute("aria-label") === "Add filter");
    assert.ok(add, "the Add filter control is on screen");
    (add as unknown as { value: string }).value = "customer";
    await mounted.React.act(async () => {
      add.dispatchEvent({ type: "change", bubbles: true, target: add, preventDefault() {}, stopPropagation() {} });
    });
    const box = () => harnessNodes(mounted.container, "INPUT").find((node) => node.getAttribute("placeholder") === "Search values");
    await mounted.until(() => box() !== undefined, "the customer filter's search box");
    assert.equal(box()?.getAttribute("aria-label"), "Search values");
  } finally {
    await mounted.unmount();
  }
});

test("a refused Parquet pick clears the ready announcement and says why", async () => {
  const raw = await openDatabase();
  const mounted = await mountApp("?sample=1000", queued(raw));
  try {
    await mounted.until(() => politeRegion(mounted.container)?.textContent === "Bridge calculated.", "the announcement");
    const picker = harnessNodes(mounted.container, "INPUT").find(
      (node) =>
        (node.getAttribute("type") ?? node.type) === "file" && (node.getAttribute("accept") ?? "").includes("csv"),
    );
    assert.ok(picker, "the data file picker is on screen");
    (picker as unknown as { files: File[] }).files = [new File(["x"], "reject.parquet")];
    await mounted.React.act(async () => {
      picker.dispatchEvent({ type: "change", bubbles: true, target: picker, preventDefault() {}, stopPropagation() {} });
    });
    await mounted.flush();
    assert.equal(politeRegion(mounted.container)?.textContent, "", "the live region no longer says the bridge is ready");
    const alert = walk(mounted.container).find((node) => node.getAttribute("role") === "alert");
    assert.ok(alert, "the refusal is on screen");
    assert.equal(alert.textContent, "Parquet files are not supported. Save the file as CSV or Excel and try again.");
  } finally {
    await mounted.unmount();
  }
});

test("a refused paste clears the ready announcement beside its alert", async () => {
  const raw = await openDatabase();
  const mounted = await mountApp("?sample=1000", queued(raw));
  try {
    await mounted.until(() => politeRegion(mounted.container)?.textContent === "Bridge calculated.", "the announcement");
    await mounted.dispatchPaste("just a sentence");
    assert.equal(
      politeRegion(mounted.container)?.textContent,
      "",
      "the live region no longer says the bridge is ready",
    );
    const alert = walk(mounted.container).find((node) => node.getAttribute("role") === "alert");
    assert.ok(alert, "the refusal is on screen");
    assert.equal(
      alert.textContent,
      "The pasted text is not a table. Copy cells from a spreadsheet, with a header row.",
    );
  } finally {
    await mounted.unmount();
  }
});

test("a refused saved setup clears the ready announcement beside its alert", async () => {
  const raw = await openDatabase();
  // The panel offers this setup for the loaded columns, but its units column is not in the file.
  (globalThis as unknown as { __bridgekitAccount: unknown }).__bridgekitAccount = {
    config: { email: true, providers: [], billing: false },
    user: { id: "u1", email: "pricer@example.com", name: "Pricer" },
    workspaces: [{ id: "w1", name: "Pricing team" }],
    plan: { role: "owner", plan: { pro: true, seats: 1 } },
    setups: [
      {
        id: "s1",
        name: "Team setup",
        createdAt: "2026-10-01T00:00:00Z",
        createdBy: "pricer@example.com",
        setup: {
          periodColumn: "period",
          grain: "value",
          unitsColumn: "missing_units",
          salesColumn: "sales",
          levels: [{ name: "customer", columns: ["customer"] }],
          filters: [],
        },
      },
    ],
  };
  const mounted = await mountApp("?sample=1000", queued(raw), { workspaces: true });
  const useButton = () =>
    harnessNodes(mounted.container, "BUTTON").find((node) => node.textContent.trim() === "Use");
  try {
    await mounted.until(() => politeRegion(mounted.container)?.textContent === "Bridge calculated.", "the announcement");
    await mounted.until(() => useButton() !== undefined, "the saved setup's Use button");
    const button = useButton();
    assert.ok(button, "the saved setup's Use button is on screen");
    await mounted.React.act(async () => {
      button.dispatchEvent({ type: "click", bubbles: true, target: button, preventDefault() {}, stopPropagation() {} });
    });
    await mounted.flush();
    assert.equal(
      politeRegion(mounted.container)?.textContent,
      "",
      "the live region no longer says the bridge is ready",
    );
    const alert = walk(mounted.container).find((node) => node.getAttribute("role") === "alert");
    assert.ok(alert, "the refusal is on screen");
    assert.equal(alert.textContent, "That saved setup does not match the columns in this data.");
  } finally {
    await mounted.unmount();
  }
});

/** Holds the period list's own query, so a read for changed settings stays open until the test releases it. */
function heldPeriodList(query: Query) {
  let open: Promise<void> | null = null;
  let release = () => {};
  return {
    query: (sql: string) => (open !== null && sql.includes("distinct_labels") ? open.then(() => query(sql)) : query(sql)),
    hold() {
      open = new Promise<void>((resolve) => {
        release = resolve;
      });
    },
    release() {
      open = null;
      release();
    },
  };
}

test("Calculate stays off while the period list for changed settings is being read", async () => {
  const raw = await openDatabase();
  const periods = heldPeriodList(queued(raw));
  const mounted = await mountApp("?sample=1000", periods.query);
  const calculateButton = () =>
    harnessNodes(mounted.container, "BUTTON").find((node) => node.textContent.trim() === "Calculate bridge");
  /** React writes the disabled prop as the attribute here, so both count, as in `isTabStop`. */
  const offered = () => {
    const button = calculateButton();
    return button !== undefined && !button.disabled && !button.hasAttribute("disabled");
  };
  const status = () => harnessByClass(mounted.container, "status").map((node) => node.textContent).join("");
  try {
    await waitForSampleRun(mounted);
    assert.equal(offered(), true, "Calculate is offered once the sample's own periods are read");

    periods.hold();
    const addFilter = harnessNodes(mounted.container, "SELECT").find(
      (node) => node.getAttribute("aria-label") === "Add filter",
    );
    assert.ok(addFilter, "the Add filter control is on screen");

    // A settings change commits before the effect that starts the read runs. That gap is
    // the one the ticket is about, so the event runs outside act and only the render's
    // own microtask is awaited.
    const globals = globalThis as unknown as {
      IS_REACT_ACT_ENVIRONMENT: boolean;
      __harnessDispatch: (type: string, event: Record<string, unknown>) => void;
    };
    const wasAct = globals.IS_REACT_ACT_ENVIRONMENT;
    globals.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      addFilter.value = "customer";
      addFilter.dispatchEvent({
        type: "change",
        bubbles: true,
        target: addFilter,
        preventDefault() {},
        stopPropagation() {},
      });
      await Promise.resolve();
      await Promise.resolve();
      assert.equal(offered(), false, "Calculate is off before the period read for the new settings starts");
      globals.__harnessDispatch("keydown", {
        key: "Enter",
        ctrlKey: true,
        target: harnessDocument.body,
        preventDefault() {},
        stopPropagation() {},
      });
      await Promise.resolve();
      assert.ok(!status().includes("Calculating"), `the shortcut started no run, but the status says ${status()}`);
    } finally {
      globals.IS_REACT_ACT_ENVIRONMENT = wasAct;
    }

    await mounted.until(() => status().includes("Reading periods"), "the period read for the new settings");
    assert.equal(offered(), false, "Calculate stays off while the read is open");

    periods.release();
    await mounted.until(offered, "Calculate to be offered again");
    assert.equal(status(), "", "the read finished");
  } finally {
    periods.release();
    await mounted.unmount();
  }
});

const PASTED = "period\tcustomer\tunits\n2025\tC0001\t10\n2026\tC0001\t12\n2026\tC0002\t7\n";

const ROWS_FAILED = "Could not finish checking the rows used. Choose Calculate bridge again.";
const VALUES_FAILED = "Could not list this column's values.";
const NAMES_LABEL = "Leave the file name, filter values and mover names out of the report";

test("the Data check says the row check failed instead of claiming it found no issues", async () => {
  const config: BridgeConfig = {
    table: "data", periodColumn: "period", prior: "2025", current: "2026",
    unitsColumn: "units", salesColumn: "sales",
    levels: [{ name: "Size", columns: ["size"] }],
  };
  const run = {
    config,
    check: {
      rows: 2, priorRows: 1, currentRows: 1, otherPeriodRows: 0, blankPeriodRows: 0,
      blankMeasureRows: 0, negativeUnitRows: 0, negativeSalesRows: 0, zeroUnitSalesRows: 0,
    },
    result: {
      priorSales: 100,
      currentSales: 120,
      effects: [],
      coverage: [{ level: 1, share: 1, label: "Exact", cells: 10, sales: 120 }],
    },
    tieOut: { prior: { period: "2025", inFile: 100, afterFilters: 100 }, current: { period: "2026", inFile: 120, afterFilters: 120 } },
    ms: 1,
    textColumns: ["size"],
    periods: ["2025", "2026"],
    description: [],
    setup: { periodColumn: "period", grain: "value", unitsColumn: "units", salesColumn: "sales", levels: [{ name: "Size", columns: ["size"] }], filters: [] },
    source: "sample",
    sample: true,
    formulaBlanks: 0,
    amounts: null,
  } as unknown as Run;
  const query: Query = async (sql) => {
    if (sql.includes("DESCRIBE")) {
      return [
        { column_name: "period", column_type: "VARCHAR" },
        { column_name: "units", column_type: "DOUBLE" },
        { column_name: "sales", column_type: "DOUBLE" },
      ];
    }
    if (sql.includes("judged")) throw new Error("the whole-row note query failed");
    return [];
  };
  run.check.negativeUnitRows = 1;
  const NO_ISSUES = "No issues found in the rows used.";
  const React = await import("react");
  const { Results } = await import("../src/app/Results.tsx");
  const mounted = await mountPanel(React.createElement(Results, { run, query: () => Promise.resolve(query) }));
  try {
    await selectResultsTab(mounted, "Data check (1)");
    const success = () => harnessByClass(mounted.container, "ok").some((node) => node.textContent === NO_ISSUES);
    await mounted.until(() => success() || panelHints(mounted.container).includes(ROWS_FAILED), "the Data check's row verdict");
    assert.ok(
      panelHints(mounted.container).includes(ROWS_FAILED),
      `the Data check says the row check failed, but its hints say ${panelHints(mounted.container)}`,
    );
    assert.ok(!success(), "the Data check does not claim it found no issues when the row check failed");
    assert.ok(harnessByClass(mounted.container, "warnings").some((node) => node.textContent.includes("1 row has negative units")), "known warnings stay visible after the row check fails");
  } finally {
    await mounted.unmount();
  }
});

test("the names checkbox is offered while the movers query is unanswered, and the report leaves names out", async () => {
  const config: BridgeConfig = {
    table: "data", periodColumn: "period", prior: "2025", current: "2026",
    unitsColumn: "units", salesColumn: "sales",
    levels: [{ name: "Size", columns: ["size"] }],
  };
  const result = {
    priorSales: 100,
    currentSales: 120,
    effects: [],
    coverage: [{ level: 1, share: 1, label: "Exact", cells: 10, sales: 120 }],
  } as unknown as Run["result"];
  const levels = [{ name: "size", columns: ["size"] }];
  const run = {
    config: { ...config, levels },
    check: {
      rows: 2, priorRows: 1, currentRows: 1, otherPeriodRows: 0, blankPeriodRows: 0,
      blankMeasureRows: 0, negativeUnitRows: 0, negativeSalesRows: 0, zeroUnitSalesRows: 0,
    },
    result,
    tieOut: { prior: { period: "2025", inFile: 100, afterFilters: 100 }, current: { period: "2026", inFile: 120, afterFilters: 120 } },
    ms: 1,
    textColumns: ["size"],
    periods: ["2025", "2026"],
    description: [],
    setup: { periodColumn: "period", grain: "value", unitsColumn: "units", salesColumn: "sales", levels, filters: [] },
    source: "sample",
    sample: true,
    formulaBlanks: 0,
    amounts: null,
  } as unknown as Run;
  let settle: { resolve: (q: Query) => void; reject: (error: unknown) => void } = { resolve: () => {}, reject: () => {} };
  const answer = new Promise<Query>((resolve, reject) => {
    settle = { resolve, reject };
  });
  const React = await import("react");
  const { roundBridge } = await import("../src/summary.ts");
  const { Summary, summaryReport } = await import("../src/app/results/Summary.tsx");
  let omitted: boolean | null = null;
  const mounted = await mountPanel(
    React.createElement(Summary, {
      run,
      result,
      shown: roundBridge(100, 120, []),
      query: () => answer,
      fresh: true,
      onOmitNames: (next: boolean) => {
        omitted = next;
      },
    }),
  );
  try {
    const label = () => harnessNodes(mounted.container, "LABEL").find((node) => node.textContent === NAMES_LABEL);
    assert.ok(label(), "the names checkbox is offered while the movers query is unanswered, but the summary hides it");
    await mounted.React.act(async () => {
      settle.reject(new Error("the movers query failed"));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await mounted.flush();
    assert.ok(label(), "the names checkbox stays offered after the movers query fails, but the summary hides it");

    const box = harnessNodes(label() as HarnessNode, "INPUT")[0];
    assert.ok(box, "the names checkbox has an input");
    box.checked = true;
    await mounted.React.act(async () => {
      const event = (type: string) => ({ type, bubbles: true, target: box, preventDefault() {}, stopPropagation() {} });
      box.dispatchEvent(event("change"));
      box.dispatchEvent(event("click"));
    });
    await mounted.flush();
    assert.equal(omitted, true, "ticking the names checkbox asks the app to leave the names out");

    const mover = {
      size: "PRODUCT-ALPHA", q0: 1, q1: 1, s0: 100, s1: 120, z0: 0, z1: 0,
      price: 0, volume: 0, new_config: 0, discontinued: 0, no_units: 0,
    };
    const q: Query = async (sql) => {
      if (sql.includes("ORDER BY abs(")) return [mover];
      if (sql.includes("AS price_effect")) return [{ sales: 0, price_effect: 0 }];
      return [];
    };
    const html = await summaryReport(
      { run, result, query: () => Promise.resolve(q), omitNames: true },
      null,
    );
    assert.ok(!html.includes("PRODUCT-ALPHA"), "the report leaves the mover name out when the choice is ticked");
    assert.ok(html.includes("<td>1</td>"), "the report shows the mover's rank when the choice is ticked");
  } finally {
    await mounted.unmount();
  }
});

test("a filter whose value list fails says it could not list the values", async () => {
  // The base code leaves the failed list unhandled, which ends a test before its
  // assertion runs; the runner's own handler is held so the view can be read.
  const outer = process.listeners("unhandledRejection");
  process.removeAllListeners("unhandledRejection");
  const quiet = () => {};
  process.on("unhandledRejection", quiet);
  let mounted: Mounted | undefined;
  try {
    const columns = [
      { name: "period", type: "VARCHAR", distinct: 2 },
      { name: "customer", type: "VARCHAR", distinct: 3 },
      { name: "units", type: "DOUBLE", distinct: 10 },
      { name: "sales", type: "DOUBLE", distinct: 10 },
    ];
    const setup = {
      periodColumn: "period",
      grain: "value",
      unitsColumn: "units",
      salesColumn: "sales",
      levels: [{ name: "customer", columns: ["customer"] }],
      filters: [{ column: "customer", mode: "include", values: [] }],
    };
    let asked = false;
    const q: Query = async (sql) => {
      if (sql.includes("ORDER BY count(*) DESC")) {
        asked = true;
        throw new Error("the filter value list failed");
      }
      return [];
    };
    const React = await import("react");
    const { SetupPanel } = await import("../src/app/SetupPanel.tsx");
    mounted = await mountPanel(
      React.createElement(SetupPanel, {
        columns,
        setup: setup as unknown as import("../src/app/setup.ts").Setup,
        periods: ["2025", "2026"],
        prior: "2025",
        current: "2026",
        query: () => Promise.resolve(q),
        rollups: [],
        totalRows: [],
        onChange() {},
        onRefine() {},
        onPrior() {},
        onCurrent() {},
      }),
    );
    const hints = () => harnessByClass(mounted!.container, "hint").map((node) => node.textContent).join(" | ");
    await mounted.until(() => asked, "the filter value list query");
    await mounted.flush();
    assert.ok(
      hints().includes(VALUES_FAILED),
      `the filter says it could not list the values, but its hints say ${hints()}`,
    );
  } finally {
    process.removeListener("unhandledRejection", quiet);
    for (const listener of outer) process.on("unhandledRejection", listener);
    if (mounted) await mounted.unmount();
  }
});

test("a paste made while a sample link waits to load is the data the visitor sees", async () => {
  holdFrames();
  const raw = await openDatabase();
  const mounted = await mountApp("?sample=1000", queued(raw));
  try {
    await mounted.dispatchPaste(PASTED);
    await mounted.until(
      () => harnessByClass(mounted.container, "source").some((node) => node.textContent.includes("Pasted cells.tsv")),
      "the pasted cells to load",
    );
    releaseFrames();
    // Give the deferred sample load its chance; after this the paste must still be what is shown.
    for (let i = 0; i < 80; i += 1) {
      await mounted.React.act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 25));
      });
      if (!harnessByClass(mounted.container, "source").some((node) => node.textContent.includes("Pasted cells.tsv"))) break;
    }
    const caption = harnessByClass(mounted.container, "source").map((node) => node.textContent).join(" ");
    assert.ok(caption.includes("Pasted cells.tsv"), `the caption names the paste, but held ${caption}`);
    assert.ok(caption.includes("3 rows"), `the caption counts the paste's rows, but held ${caption}`);
    const dense = harnessByClass(mounted.container, "dense")[0];
    assert.ok(dense, "the preview table is on screen");
    const firstRow = harnessNodes(dense, "TR")[1];
    assert.ok(firstRow, "the preview has a first row");
    assert.deepEqual(
      harnessNodes(firstRow, "TD").map((cell) => cell.textContent),
      ["2025", "C0001", "10"],
      "the first preview row is the paste's first row",
    );
  } finally {
    releaseFrames();
    await mounted.unmount();
  }
});

test("a refused file pick made before a sample link's load cancels that load", async () => {
  holdFrames();
  const raw = await openDatabase();
  const mounted = await mountApp("?sample=1000", queued(raw));
  const picker = () =>
    harnessNodes(mounted.container, "INPUT").find(
      (node) =>
        (node.getAttribute("type") ?? node.type) === "file" && (node.getAttribute("accept") ?? "").includes("csv"),
    );
  try {
    const input = picker();
    assert.ok(input, "the data file picker is on screen");
    (input as unknown as { files: File[] }).files = [new File(["PAR1"], "reject.parquet")];
    await mounted.React.act(async () => {
      input.dispatchEvent({ type: "change", bubbles: true, target: input, preventDefault() {}, stopPropagation() {} });
    });
    await mounted.flush();
    releaseFrames();
    // Give the deferred sample load its chance; after this the refusal must still be what is shown.
    for (let i = 0; i < 80; i += 1) {
      await mounted.React.act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 25));
      });
      if (politeRegion(mounted.container)?.textContent !== "") break;
    }
    const alert = walk(mounted.container).find((node) => node.getAttribute("role") === "alert");
    assert.ok(alert, "the refusal is still on screen after the sample's turn");
    assert.equal(alert.textContent, "Parquet files are not supported. Save the file as CSV or Excel and try again.");
    assert.equal(politeRegion(mounted.container)?.textContent, "", "no bridge is announced");
    const caption = harnessByClass(mounted.container, "source").map((node) => node.textContent).join("");
    assert.equal(caption, "No data loaded", "the page is back on the start screen with no table");
  } finally {
    releaseFrames();
    await mounted.unmount();
  }
});

const asideOf = (mounted: Mounted) => harnessNodes(mounted.container, "ASIDE")[0];
const buttonNamed = (mounted: Mounted, name: string) =>
  harnessNodes(mounted.container, "BUTTON").find((node) => node.textContent.replace("×", "").trim() === name);

async function act(mounted: Mounted, node: HarnessElement | undefined, type: "click" | "change" | "input") {
  assert.ok(node, `there is something to ${type}`);
  await mounted.React.act(async () => {
    node.dispatchEvent({ type, bubbles: true, target: node, preventDefault() {}, stopPropagation() {} });
  });
  await mounted.flush();
}

async function addFilter(mounted: Mounted, column: string) {
  const add = harnessNodes(mounted.container, "SELECT").find((node) => node.getAttribute("aria-label") === "Add filter");
  assert.ok(add, "the Add filter control is on screen");
  add.value = column;
  await act(mounted, add, "change");
}

test("a calculation folds the setup, and Edit setup opens and folds it again with the periods beside it", async () => {
  const raw = await openDatabase();
  const mounted = await mountApp("?sample=1000", queued(raw));
  try {
    await waitForSampleRun(mounted);
    const aside = asideOf(mounted);
    assert.ok(aside.hasAttribute("hidden"), "the setup folds once its bridge is calculated");
    const edit = buttonNamed(mounted, "Edit setup");
    assert.ok(edit, "the result offers Edit setup");
    assert.equal(edit.getAttribute("aria-expanded"), "false");
    assert.equal(edit.getAttribute("aria-controls"), aside.getAttribute("id"));
    assert.ok(harnessByClass(mounted.container, "title-row")[0].textContent.includes("2025 to 2026"));

    await act(mounted, edit, "click");
    assert.ok(!aside.hasAttribute("hidden"), "Edit setup opens the setup");
    assert.equal(buttonNamed(mounted, "Edit setup")?.getAttribute("aria-expanded"), "true");
    assert.equal(harnessDocument.activeElement, harnessNodes(aside, "SELECT")[0], "focus is on the first setup control");

    await act(mounted, buttonNamed(mounted, "Edit setup"), "click");
    assert.ok(aside.hasAttribute("hidden"), "the same button folds it without a new calculation");
  } finally {
    await mounted.unmount();
  }
});

test("a changed setup stays open until it is calculated, and folding keeps its attribute order and the filter's search text", async () => {
  const raw = await openDatabase();
  const mounted = await mountApp("?sample=1000", queued(raw));
  const search = () => harnessNodes(mounted.container, "INPUT").find((node) => node.getAttribute("aria-label") === "Search values");
  const order = () => harnessNodes(harnessByClass(mounted.container, "levels")[0], "LI").map((level) => level.textContent);
  try {
    await waitForSampleRun(mounted);
    await act(mounted, buttonNamed(mounted, "Edit setup"), "click");
    const [first, second, ...rest] = order().map((level) => level.slice(1));
    await act(mounted, harnessNodes(mounted.container, "BUTTON").find((node) => node.getAttribute("aria-label") === "Move down"), "click");
    const moved = order();
    assert.deepEqual(moved.map((level) => level.slice(1)), [second, first, ...rest], "Move down swaps the first two attributes");
    await addFilter(mounted, "customer");
    await mounted.until(() => search() !== undefined, "the filter's search box");
    assert.ok(!asideOf(mounted).hasAttribute("hidden"), "a changed setup is open");
    assert.ok(mounted.container.textContent.includes("The setup changed since this bridge was calculated."));
    assert.equal(buttonNamed(mounted, "Edit setup"), undefined, "a changed setup cannot be folded away");

    const box = search();
    assert.ok(box);
    // A browser reports an input with no type as text.
    box.type = "text";
    // Past React's own setter, or it takes the typed text for a value it wrote.
    Object.getOwnPropertyDescriptor(HarnessElement.prototype, "value")?.set?.call(box, "C000");
    await act(mounted, box, "input");
    await mounted.until(() => !buttonNamed(mounted, "Calculate bridge")?.hasAttribute("disabled"), "Calculate to be offered");
    await act(mounted, buttonNamed(mounted, "Calculate bridge"), "click");
    await mounted.until(() => asideOf(mounted).hasAttribute("hidden"), "the new bridge to fold the setup");
    assert.equal(search(), box, "the folded setup keeps the very search box the visitor typed in");
    assert.equal(box.value, "C000");
    assert.deepEqual(order(), moved, "and the attribute order");
  } finally {
    await mounted.unmount();
  }
});

test("a calculation that fails opens a folded setup beside its error", async () => {
  const raw = await openDatabase();
  let broken = false;
  const mounted = await mountApp(
    "?sample=1000",
    queued(async (sql) => {
      if (broken && sql.includes("bridge_cells")) throw new Error("Out of memory");
      return raw(sql);
    }),
  );
  try {
    await waitForSampleRun(mounted);
    assert.ok(asideOf(mounted).hasAttribute("hidden"));
    broken = true;
    await mounted.React.act(async () => {
      (globalThis as unknown as { __harnessDispatch: (type: string, event: Record<string, unknown>) => void }).__harnessDispatch(
        "keydown",
        { key: "Enter", ctrlKey: true, target: harnessDocument.body, preventDefault() {}, stopPropagation() {} },
      );
    });
    await mounted.until(() => walk(mounted.container).some((node) => node.getAttribute("role") === "alert"), "the error");
    assert.ok(!asideOf(mounted).hasAttribute("hidden"), "the setup is open after the failure");
  } finally {
    await mounted.unmount();
  }
});

test("one Choose file is on the page at a time: beside the example, then in the header once data is loaded", async () => {
  const raw = await openDatabase();
  const mounted = await mountApp("", queued(raw));
  const pickers = () => harnessNodes(mounted.container, "LABEL").filter((node) => node.textContent.startsWith("Choose file"));
  const header = () => harnessNodes(mounted.container, "HEADER")[0];
  try {
    await mounted.until(() => mounted.container.textContent.includes("What the file should look like"), "the start screen");
    assert.equal(pickers().length, 1, "the start screen has one Choose file");
    assert.ok(!walk(header()).includes(pickers()[0]), "it is beside the example, not in the header");

    await mounted.dispatchPaste(PASTED);
    await mounted.until(() => buttonNamed(mounted, "Calculate bridge") !== undefined, "the pasted cells to load");
    assert.equal(pickers().length, 1, "loaded data has one Choose file before its first result");
    assert.ok(walk(header()).includes(pickers()[0]), "it is in the header");
  } finally {
    await mounted.unmount();
  }
});

/** The `display` each class ends with in styles.css on a screen of this width and pointer. */
function displayByClass(screen: { width: number; coarse: boolean }): Map<string, string> {
  const css = readFileSync(new URL("../src/app/styles.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const applies = (query: string): boolean => {
    if (query === "(pointer: coarse)") return screen.coarse;
    const width = /^\(max-width: (\d+)px\)$/.exec(query);
    return width !== null && screen.width <= Number(width[1]);
  };
  const display = new Map<string, string>();
  for (const [, query, inside, rule] of css.matchAll(/@media ([^{]+?)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}|([^{}@]+\{[^{}]*\})/g)) {
    if (query !== undefined && !query.split(",").some((part) => applies(part.trim()))) continue;
    for (const [, name, value] of (rule ?? inside).matchAll(/(?:^|\})\s*\.([\w-]+)\s*\{\s*display:\s*([\w-]+)/g)) display.set(name, value);
  }
  return display;
}

test("the line over the first rows says where the setup is with a mouse, and names no place or key on a touch screen", async () => {
  const raw = await openDatabase();
  const mounted = await mountApp("", queued(raw));
  try {
    await mounted.until(() => mounted.container.textContent.includes("What the file should look like"), "the start screen");
    await mounted.dispatchPaste(PASTED);
    await mounted.until(() => harnessByClass(mounted.container, "dense").length === 1, "the first rows");
    const line = harnessByClass(mounted.container, "hint").find((node) => node.textContent.includes("First rows of the file."));
    assert.ok(line, "a line stands over the first rows");

    const read = (node: HarnessElement, display: Map<string, string>): string => {
      const names = (node.getAttribute?.("class") ?? "").split(" ");
      if (names.some((name) => display.get(name) === "none")) return "";
      return node.childNodes.some((child) => child.nodeType === 1)
        ? node.childNodes.map((child) => read(child as HarnessElement, display)).join("")
        : node.textContent;
    };
    for (const width of [360, 390, 720, 721, 1024, 1440]) {
      assert.equal(
        read(line, displayByClass({ width, coarse: true })),
        "First rows of the file. Set up the bridge, then choose Calculate bridge.",
        `on a ${width}px touch screen`,
      );
      assert.equal(
        read(line, displayByClass({ width, coarse: false })),
        width > 720
          ? "First rows of the file. Set up the bridge on the left, then choose Calculate bridge (Ctrl+Enter)."
          : "First rows of the file. Set up the bridge above, then choose Calculate bridge.",
        `at ${width}px with a mouse`,
      );
    }
  } finally {
    await mounted.unmount();
  }
});
