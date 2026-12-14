// Runs the real plugin handlers (code.js) against a fake scene graph with real
// transform maths: rotation, absolute coordinates, clone parent, pageId,
// fonts with fallback and per-range text fills.

import { describe, expect, test } from "bun:test";
import { loadPlugin } from "./helpers/fake_scene";

const close = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(1e-6);

describe("set_rotation", () => {
  test("rotates around the centre, not the top-left", async () => {
    const p = loadPlugin();
    const card = p.frame("Card", p.page1, 100, 200, 200, 100);
    const r = await p.run("set_rotation", { nodeId: card.id, degrees: 90 });
    close(r.rotation, 90);
    // Centre was (200, 250) and must stay there.
    close(r.centre.x, 200);
    close(r.centre.y, 250);
    // Rotated 90 CCW the top-left corner (the origin) moves to (150, 350):
    // centre + R * (-100, -50) with R = [[0, 1], [-1, 0]].
    close(card.x, 150);
    close(card.y, 350);
    // Rotating back restores the original placement.
    await p.run("set_rotation", { nodeId: card.id, degrees: 0 });
    close(card.x, 100);
    close(card.y, 200);
  });

  test("keeps the centre for an already rotated node and negative angles", async () => {
    const p = loadPlugin();
    const n = p.frame("N", p.page1, 0, 0, 80, 40);
    await p.run("set_rotation", { nodeId: n.id, degrees: 30 });
    const before = (await p.run("set_rotation", { nodeId: n.id, degrees: 30 })).centre;
    const r = await p.run("set_rotation", { nodeId: n.id, degrees: -12.5 });
    close(r.rotation, -12.5);
    close(r.centre.x, before.x);
    close(r.centre.y, before.y);
    close(before.x, 40);
    close(before.y, 20);
  });

  test("errors on bad input", async () => {
    const p = loadPlugin();
    await expect(p.run("set_rotation", { nodeId: "9:9", degrees: 5 })).rejects.toThrow(/not found/);
    await expect(p.run("set_rotation", { nodeId: p.page1.id, degrees: 5 })).rejects.toThrow();
  });
});

describe("absolute coordinates", () => {
  test("move_node absolute converts through nested parents", async () => {
    const p = loadPlugin();
    const outer = p.frame("Outer", p.page1, 1000, 500, 800, 800);
    const inner = p.frame("Inner", outer, 50, 60, 400, 400);
    const dot = p.frame("Dot", inner, 0, 0, 10, 10);
    const r = await p.run("move_node", { nodeId: dot.id, x: 1100, y: 600, absolute: true });
    expect(r.x).toBe(50);
    expect(r.y).toBe(40);
    expect(r.absoluteX).toBe(1100);
    expect(r.absoluteY).toBe(600);
    // Without the flag x/y stay parent-relative (unchanged behaviour).
    const r2 = await p.run("move_node", { nodeId: dot.id, x: 5, y: 6 });
    expect(r2.x).toBe(5);
    expect(r2.absoluteX).toBe(1055);
  });

  test("move_node absolute inside a rotated frame", async () => {
    const p = loadPlugin();
    const rotated = p.frame("Rotated", p.page1, 0, 0, 200, 200);
    rotated.rotation = 90; // about its origin
    const child = p.frame("Child", rotated, 0, 0, 10, 10);
    const r = await p.run("move_node", { nodeId: child.id, x: 30, y: -40, absolute: true });
    close(r.absoluteX, 30);
    close(r.absoluteY, -40);
  });

  test("move_node absolute inside a group uses the group's parent space", async () => {
    const p = loadPlugin();
    const frame = p.frame("Frame", p.page1, 300, 300, 500, 500);
    const group = p.frame("Group", frame, 20, 20, 100, 100, "GROUP");
    const child = p.frame("Child", group, 25, 25, 10, 10);
    const r = await p.run("move_node", { nodeId: child.id, x: 400, y: 410, absolute: true });
    expect(r.x).toBe(100);
    expect(r.y).toBe(110);
  });

  test("set_parent absolute places at page coordinates; default keeps page position", async () => {
    const p = loadPlugin();
    const target = p.frame("Target", p.page1, 500, 500, 300, 300);
    const a = p.frame("A", p.page1, 10, 20, 10, 10);
    const r = await p.run("set_parent", { nodeId: a.id, parentId: target.id, x: 600, y: 650, absolute: true });
    expect(r.x).toBe(100);
    expect(r.y).toBe(150);
    expect(r.pageId).toBe(p.page1.id);
    const b = p.frame("B", p.page1, 510, 520, 10, 10);
    const r2 = await p.run("set_parent", { nodeId: b.id, parentId: target.id });
    expect(r2.x).toBe(10);
    expect(r2.y).toBe(20);
    // Relative x/y still work as before.
    const c = p.frame("C", p.page1, 0, 0, 10, 10);
    const r3 = await p.run("set_parent", { nodeId: c.id, parentId: target.id, x: 7, y: 8 });
    expect(r3.x).toBe(7);
    expect(r3.absoluteX).toBe(507);
  });
});

describe("clone_node parentId", () => {
  test("default: clone stays in the original's parent", async () => {
    const p = loadPlugin();
    const frame = p.frame("Frame", p.page1, 100, 100, 300, 300);
    const icon = p.frame("Icon", frame, 10, 10, 20, 20);
    const r = await p.run("clone_node", { nodeId: icon.id });
    expect(r.parentId).toBe(frame.id);
    expect(r.x).toBe(10);
  });

  test("into another frame, keeping the page position", async () => {
    const p = loadPlugin();
    const a = p.frame("A", p.page1, 100, 100, 300, 300);
    const b = p.frame("B", p.page1, 1000, 0, 300, 300);
    const icon = p.frame("Icon", a, 10, 10, 20, 20);
    const r = await p.run("clone_node", { nodeId: icon.id, parentId: b.id });
    expect(r.parentId).toBe(b.id);
    expect(r.absoluteX).toBe(110);
    expect(r.absoluteY).toBe(110);
    expect(a.children).toHaveLength(1);
    expect(b.children).toHaveLength(1);
  });

  test("into another page with x/y, and absolute x/y into a frame", async () => {
    const p = loadPlugin();
    const a = p.frame("A", p.page1, 100, 100, 300, 300);
    const icon = p.frame("Icon", a, 10, 10, 20, 20);
    const r = await p.run("clone_node", { nodeId: icon.id, parentId: p.page2.id, x: 5, y: 6 });
    expect(r.parentId).toBe(p.page2.id);
    expect(r.pageId).toBe(p.page2.id);
    expect(r.pageName).toBe("Archive");
    expect(r.x).toBe(5);
    const r2 = await p.run("clone_node", { nodeId: icon.id, parentId: a.id, x: 150, y: 160, absolute: true });
    expect(r2.x).toBe(50);
    expect(r2.y).toBe(60);
  });

  test("bad parent leaves no stray clone; can't clone into itself", async () => {
    const p = loadPlugin();
    const a = p.frame("A", p.page1, 0, 0, 300, 300);
    const inner = p.frame("Inner", a, 0, 0, 10, 10);
    await expect(p.run("clone_node", { nodeId: a.id, parentId: "9:9" })).rejects.toThrow(/not found/);
    await expect(p.run("clone_node", { nodeId: a.id, parentId: inner.id })).rejects.toThrow(/inside the node/);
    expect(p.page1.children).toHaveLength(1);
  });
});

describe("pageId on create", () => {
  test("create_text/rectangle/frame land on pageId and report the page", async () => {
    const p = loadPlugin();
    const t = await p.run("create_text", { x: 1, y: 2, text: "Hi", pageId: p.page2.id });
    expect(t.pageId).toBe(p.page2.id);
    expect(t.pageName).toBe("Archive");
    expect(p.page2.children.map((c: any) => c.id)).toContain(t.id);
    const rect = await p.run("create_rectangle", { x: 0, y: 0, width: 5, height: 5, pageId: p.page2.id });
    expect(rect.pageId).toBe(p.page2.id);
    const frame = await p.run("create_frame", { x: 0, y: 0, width: 5, height: 5, pageId: p.page2.id });
    expect(frame.pageId).toBe(p.page2.id);
    // Without pageId: the open page, and it says which.
    const t2 = await p.run("create_text", { x: 0, y: 0, text: "Open page" });
    expect(t2.pageId).toBe(p.page1.id);
    expect(t2.pageName).toBe("Screens");
  });

  test("parentId wins over pageId; a non-page pageId fails without a stray node", async () => {
    const p = loadPlugin();
    const f = p.frame("F", p.page1, 0, 0, 100, 100);
    const t = await p.run("create_text", { x: 0, y: 0, text: "In frame", parentId: f.id, pageId: p.page2.id });
    expect(t.parentId).toBe(f.id);
    expect(t.pageId).toBe(p.page1.id);
    await expect(p.run("create_rectangle", { x: 0, y: 0, width: 1, height: 1, pageId: f.id })).rejects.toThrow(
      /not a PAGE/
    );
    expect(f.children).toHaveLength(1);
    expect(p.page1.children).toHaveLength(1);
  });
});

describe("fonts", () => {
  const fonts = [
    { family: "Inter", style: "Regular" },
    { family: "Inter", style: "Bold" },
    { family: "Montserrat", style: "Regular" },
    { family: "Montserrat", style: "Bold" },
    { family: "Montserrat", style: "SemiBold" },
    { family: "Montserrat", style: "Bold Italic" },
  ];

  test("create_text uses fontFamily + fontStyle", async () => {
    const p = loadPlugin({ fonts });
    const t = await p.run("create_text", { x: 0, y: 0, text: "Title", fontFamily: "Montserrat", fontStyle: "Bold" });
    expect(t.fontName).toEqual({ family: "Montserrat", style: "Bold" });
    expect(t.fontWarning).toBeUndefined();
  });

  test("fontWeight still works, and maps to the family's own style name", async () => {
    const p = loadPlugin({ fonts });
    const inter = await p.run("create_text", { x: 0, y: 0, text: "B", fontWeight: 700 });
    expect(inter.fontName).toEqual({ family: "Inter", style: "Bold" });
    // 600 = "Semi Bold" which Montserrat spells "SemiBold": matched silently.
    const t = await p.run("create_text", { x: 0, y: 0, text: "S", fontFamily: "Montserrat", fontWeight: 600 });
    expect(t.fontName).toEqual({ family: "Montserrat", style: "SemiBold" });
    expect(t.fontWarning).toBeUndefined();
  });

  test("missing style picks the closest of the family with a warning", async () => {
    const p = loadPlugin({ fonts });
    const t = await p.run("create_text", { x: 0, y: 0, text: "X", fontFamily: "Montserrat", fontStyle: "Black" });
    expect(t.fontName).toEqual({ family: "Montserrat", style: "Bold" });
    expect(t.fontWarning).toMatch(/Montserrat Black/);
  });

  test("missing family falls back to Inter with a clear warning", async () => {
    const p = loadPlugin({ fonts });
    const t = await p.run("create_text", { x: 0, y: 0, text: "X", fontFamily: "Nope Sans", fontStyle: "Bold" });
    expect(t.fontName).toEqual({ family: "Inter", style: "Bold" });
    expect(t.fontWarning).toMatch(/Nope Sans Bold.*not available.*Inter Bold/);
  });

  test("set_text_style changes font, size, line height, letter spacing, alignment", async () => {
    const p = loadPlugin({ fonts });
    const node = p.text("Headline", p.page1, "Hello world");
    const r = await p.run("set_text_style", {
      nodeId: node.id,
      fontFamily: "Montserrat",
      fontStyle: "Bold",
      fontSize: 64,
      lineHeight: { unit: "PERCENT", value: 110 },
      letterSpacing: { unit: "PIXELS", value: -1 },
      textAlign: "CENTER",
    });
    expect(r.fontName).toEqual({ family: "Montserrat", style: "Bold" });
    expect(r.fontSize).toBe(64);
    expect(r.lineHeight).toEqual({ unit: "PERCENT", value: 110 });
    expect(r.letterSpacing).toEqual({ unit: "PIXELS", value: -1 });
    expect(r.textAlign).toBe("CENTER");
    expect(r.fontWarning).toBeUndefined();
  });

  test("set_text_style keeps the style when only the family changes; errors on non-text", async () => {
    const p = loadPlugin({ fonts });
    const node = p.text("T", p.page1, "Hey", { family: "Inter", style: "Bold" });
    const r = await p.run("set_text_style", { nodeId: node.id, fontFamily: "Montserrat" });
    expect(r.fontName).toEqual({ family: "Montserrat", style: "Bold" });
    const f = p.frame("F", p.page1, 0, 0);
    await expect(p.run("set_text_style", { nodeId: f.id, fontSize: 10 })).rejects.toThrow(/not TEXT/);
  });
});

describe("set_text_range_fill", () => {
  const blue = { r: 0, g: 0.4, b: 1, a: 1 };

  test("colours several ranges, loading fonts first", async () => {
    const p = loadPlugin();
    const node = p.text("T", p.page1, "Edit videos with AI");
    const r = await p.run("set_text_range_fill", {
      nodeId: node.id,
      ranges: [
        { start: 0, end: 4, color: blue },
        { start: 17, end: 19, color: { r: 1, g: 0, b: 0, a: 0.5 } },
      ],
    });
    expect(r.ranges.map((x: any) => x.text)).toEqual(["Edit", "AI"]);
    expect(r.ranges[0].color).toBe("#0066ff");
    expect(node.getRangeFills(0, 1)[0].color).toEqual({ r: 0, g: 0.4, b: 1 });
    expect(node.getRangeFills(17, 18)[0].opacity).toBe(0.5);
    expect(node.getRangeFills(5, 6)[0]).toBeNull(); // untouched
  });

  test("rejects ranges past the end of the text", async () => {
    const p = loadPlugin();
    const node = p.text("T", p.page1, "Short");
    await expect(
      p.run("set_text_range_fill", { nodeId: node.id, ranges: [{ start: 2, end: 10, color: blue }] })
    ).rejects.toThrow(/outside the text \(length 5\)/);
  });
});
