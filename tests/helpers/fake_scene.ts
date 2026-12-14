// A small fake Figma scene graph (pages, frames, groups, rectangles, text) with
// real transform maths, for running the plugin's command handlers (code.js)
// directly in a VM: `const plugin = loadPlugin(); await plugin.run("move_node", {...})`.

import { readFileSync } from "fs";
import path from "path";
import vm from "vm";

const CODE_JS = path.join(import.meta.dir, "..", "..", "src", "cursor_mcp_plugin", "code.js");

type M = [[number, number, number], [number, number, number]];

const multiply = (p: M, c: M): M => [
  [p[0][0] * c[0][0] + p[0][1] * c[1][0], p[0][0] * c[0][1] + p[0][1] * c[1][1], p[0][0] * c[0][2] + p[0][1] * c[1][2] + p[0][2]],
  [p[1][0] * c[0][0] + p[1][1] * c[1][0], p[1][0] * c[0][1] + p[1][1] * c[1][1], p[1][0] * c[0][2] + p[1][1] * c[1][2] + p[1][2]],
];
const IDENTITY: M = [[1, 0, 0], [0, 1, 0]];

export interface SceneOptions {
  /** Fonts Figma can load (family + style). */
  fonts?: Array<{ family: string; style: string }>;
}

export function loadPlugin(opts: SceneOptions = {}) {
  let nextId = 100;
  const all = new Map<string, any>();
  const mixed = Symbol("mixed");
  const fonts = opts.fonts ?? [
    { family: "Inter", style: "Regular" },
    { family: "Inter", style: "Bold" },
    { family: "Inter", style: "Semi Bold" },
  ];
  const loadedFonts = new Set<string>();
  const key = (f: { family: string; style: string }) => `${f.family}::${f.style}`;
  const requireFont = (f: { family: string; style: string }) => {
    if (!loadedFonts.has(key(f))) throw new Error(`unloaded font "${f.family} ${f.style}"`);
  };

  class Node {
    id: string;
    type: string;
    name: string;
    parent: any = null;
    children: any[] = [];
    relativeTransform: M = [[1, 0, 0], [0, 1, 0]];
    width = 100;
    height = 100;
    fills: any[] = [];
    constructor(type: string, name?: string, id?: string) {
      this.type = type;
      this.id = id ?? `1:${nextId++}`;
      this.name = name ?? type;
      all.set(this.id, this);
    }
    get x() {
      return this.relativeTransform[0][2];
    }
    set x(v: number) {
      this.relativeTransform = [[this.relativeTransform[0][0], this.relativeTransform[0][1], v], this.relativeTransform[1]];
    }
    get y() {
      return this.relativeTransform[1][2];
    }
    set y(v: number) {
      this.relativeTransform = [this.relativeTransform[0], [this.relativeTransform[1][0], this.relativeTransform[1][1], v]];
    }
    get rotation() {
      const t = this.relativeTransform;
      return (Math.atan2(-t[1][0], t[0][0]) * 180) / Math.PI;
    }
    // Like Figma: rotates about the node's origin (top-left); x/y stay put.
    set rotation(deg: number) {
      const r = (deg * Math.PI) / 180;
      const c = Math.cos(r);
      const s = Math.sin(r);
      this.relativeTransform = [[c, s, this.x], [-s, c, this.y]];
    }
    get absoluteTransform(): M {
      // Group children are positioned in the group's parent's space.
      let space = this.parent;
      while (space && (space.type === "GROUP" || space.type === "BOOLEAN_OPERATION")) space = space.parent;
      const base = space && space.type !== "PAGE" ? space.absoluteTransform : IDENTITY;
      return multiply(base, this.relativeTransform);
    }
    resize(w: number, h: number) {
      this.width = w;
      this.height = h;
    }
    appendChild(child: any) {
      this.insertChild(this.children.length, child);
    }
    insertChild(index: number, child: any) {
      if (child.parent) child.parent.children.splice(child.parent.children.indexOf(child), 1);
      this.children.splice(index, 0, child);
      child.parent = this;
    }
    remove() {
      if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1);
      this.parent = null;
      all.delete(this.id);
    }
    clone() {
      const copy: any = new (this.constructor as any)(this.type, this.name);
      copy.relativeTransform = this.relativeTransform.map((r) => [...r]) as M;
      copy.width = this.width;
      copy.height = this.height;
      if ("characters" in this) {
        copy.chars = (this as any).chars.map((c: any) => ({ ...c }));
        copy.nodeFont = { ...(this as any).nodeFont };
      }
      for (const child of this.children) copy.appendChild(child.clone());
      // Figma parents a clone like its original
      if (this.parent) this.parent.appendChild(copy);
      return copy;
    }
  }

  // Pages have children but no x/y, rotation or transforms, like in Figma.
  class Page {
    id: string;
    type = "PAGE";
    name: string;
    parent: any = null;
    children: any[] = [];
    loaded = false;
    selection: any[] = [];
    constructor(_type: string, name: string, id: string) {
      this.id = id;
      this.name = name;
      all.set(id, this);
    }
    async loadAsync() {
      this.loaded = true;
    }
    appendChild(child: any) {
      Node.prototype.appendChild.call(this, child);
    }
    insertChild(index: number, child: any) {
      Node.prototype.insertChild.call(this, index, child);
    }
  }

  // Text keeps per-character style so range methods can be checked.
  class Text extends Node {
    chars: Array<{ fill: any; font: { family: string; style: string } }> = [];
    nodeFont = { family: "Inter", style: "Regular" };
    fontSize = 12;
    lineHeight: any = { unit: "AUTO" };
    letterSpacing: any = { unit: "PERCENT", value: 0 };
    textAlignHorizontal = "LEFT";
    constructor(type = "TEXT", name?: string, id?: string) {
      super(type, name, id);
    }
    get characters() {
      return this.chars.map((c: any) => c.ch).join("");
    }
    set characters(v: string) {
      requireFont(this.nodeFont);
      this.chars = [...v].map((ch) => ({ ch, fill: this.fills[0] ?? null, font: { ...this.nodeFont } })) as any;
    }
    get fontName(): any {
      if (this.chars.length === 0) return this.nodeFont;
      const first = key(this.chars[0].font);
      return this.chars.every((c) => key(c.font) === first) ? this.chars[0].font : mixed;
    }
    set fontName(f: any) {
      requireFont(f);
      this.nodeFont = { ...f };
      for (const c of this.chars) c.font = { ...f };
    }
    getRangeFontName(s: number, e: number) {
      const first = key(this.chars[s].font);
      return this.chars.slice(s, e).every((c) => key(c.font) === first) ? this.chars[s].font : mixed;
    }
    getRangeAllFontNames(s: number, e: number) {
      const seen = new Map<string, any>();
      for (const c of this.chars.slice(s, e)) seen.set(key(c.font), c.font);
      return [...seen.values()];
    }
    setRangeFontName(s: number, e: number, f: any) {
      requireFont(f);
      for (const c of this.chars.slice(s, e)) c.font = { ...f };
      this.nodeFont = { ...f };
    }
    setRangeFills(s: number, e: number, fills: any[]) {
      for (const c of this.chars.slice(s, e)) requireFont(c.font);
      for (const c of this.chars.slice(s, e)) c.fill = fills[0];
    }
    getRangeFills(s: number, e: number) {
      return [this.chars[s].fill];
    }
  }

  const document = { type: "DOCUMENT", id: "0:0", name: "Doc", parent: null, children: [] as any[] };
  const makePage = (id: string, name: string) => {
    const p = new Page("PAGE", name, id);
    p.parent = document;
    document.children.push(p);
    return p;
  };
  const page1 = makePage("0:1", "Screens");
  const page2 = makePage("0:2", "Archive");

  const figma: any = {
    mixed,
    currentPage: page1,
    root: document,
    showUI() {},
    on() {},
    notify() {},
    ui: { postMessage() {}, onmessage: null },
    clientStorage: { async getAsync() { return "test"; }, async setAsync() {} },
    async getNodeByIdAsync(id: string) {
      return all.get(id) ?? null;
    },
    async setCurrentPageAsync(p: any) {
      figma.currentPage = p;
    },
    async loadFontAsync(f: { family: string; style: string }) {
      if (!fonts.some((x) => x.family === f.family && x.style === f.style)) {
        throw new Error(`The font "${f.family} ${f.style}" could not be loaded`);
      }
      loadedFonts.add(key(f));
    },
    async listAvailableFontsAsync() {
      return fonts.map((fontName) => ({ fontName }));
    },
    createRectangle: () => new Node("RECTANGLE", "Rectangle"),
    createFrame: () => new Node("FRAME", "Frame"),
    createText: () => new Text("TEXT", "Text"),
  };
  // figma.createX() parents to the current page, like Figma.
  for (const k of ["createRectangle", "createFrame", "createText"]) {
    const make = figma[k];
    figma[k] = () => {
      const n = make();
      figma.currentPage.appendChild(n);
      return n;
    };
  }

  const context = vm.createContext({
    figma,
    __html__: "",
    console: { log() {}, warn() {}, error() {}, info() {} },
    setTimeout,
    clearTimeout,
    Promise,
    Uint8Array,
  });
  vm.runInContext(readFileSync(CODE_JS, "utf8"), context, { filename: "code.js" });

  const frame = (name: string, parent: any, x: number, y: number, w = 100, h = 100, type = "FRAME") => {
    const n = new Node(type, name);
    parent.appendChild(n);
    n.x = x;
    n.y = y;
    n.resize(w, h);
    return n;
  };
  const text = (name: string, parent: any, chars: string, font = { family: "Inter", style: "Regular" }) => {
    const n = new Text("TEXT", name);
    parent.appendChild(n);
    loadedFonts.add(key(font));
    n.nodeFont = { ...font };
    n.characters = chars;
    loadedFonts.clear(); // the plugin has to load fonts itself
    return n;
  };

  return {
    figma,
    page1,
    page2,
    frame,
    text,
    loadedFonts,
    run: (command: string, params: any) => (context as any).handleCommand(command, params),
  };
}
