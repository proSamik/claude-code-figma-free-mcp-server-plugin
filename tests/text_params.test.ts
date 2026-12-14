import { describe, expect, test } from "bun:test";
import {
  normalizeTextRangeFills,
  parseLetterSpacing,
  parseLineHeight,
} from "../src/talk_to_figma_mcp/text_params";

describe("parseLineHeight", () => {
  test("numbers, px, percent and AUTO", () => {
    expect(parseLineHeight(40)).toEqual({ unit: "PIXELS", value: 40 });
    expect(parseLineHeight("40px")).toEqual({ unit: "PIXELS", value: 40 });
    expect(parseLineHeight("120%")).toEqual({ unit: "PERCENT", value: 120 });
    expect(parseLineHeight("auto")).toEqual({ unit: "AUTO" });
    expect(parseLineHeight(" 1.5 ")).toEqual({ unit: "PIXELS", value: 1.5 });
  });

  test("rejects junk and non-positive values", () => {
    expect(() => parseLineHeight("tall")).toThrow(/lineHeight/);
    expect(() => parseLineHeight(0)).toThrow(/greater than 0/);
    expect(() => parseLineHeight(Number.NaN)).toThrow();
  });
});

describe("parseLetterSpacing", () => {
  test("px and percent, negative allowed", () => {
    expect(parseLetterSpacing(-0.5)).toEqual({ unit: "PIXELS", value: -0.5 });
    expect(parseLetterSpacing("-2%")).toEqual({ unit: "PERCENT", value: -2 });
    expect(parseLetterSpacing("3px")).toEqual({ unit: "PIXELS", value: 3 });
  });

  test("AUTO is not valid for letter spacing", () => {
    expect(() => parseLetterSpacing("AUTO")).toThrow(/letterSpacing/);
  });
});

describe("normalizeTextRangeFills", () => {
  test("one range with default alpha", () => {
    expect(normalizeTextRangeFills({ start: 0, end: 5, r: 1, g: 0, b: 0 })).toEqual([
      { start: 0, end: 5, color: { r: 1, g: 0, b: 0, a: 1 } },
    ]);
  });

  test("a list of ranges", () => {
    const out = normalizeTextRangeFills({
      ranges: [
        { start: 0, end: 3, r: 0, g: 0, b: 0 },
        { start: 4, end: 9, r: 0.2, g: 0.4, b: 1, a: 0.5 },
      ],
    });
    expect(out).toHaveLength(2);
    expect(out[1]).toEqual({ start: 4, end: 9, color: { r: 0.2, g: 0.4, b: 1, a: 0.5 } });
  });

  test("validation errors", () => {
    expect(() => normalizeTextRangeFills({})).toThrow(/Pass start, end/);
    expect(() =>
      normalizeTextRangeFills({ start: 0, end: 2, r: 1, g: 1, b: 1, ranges: [{ start: 0, end: 1, r: 0, g: 0, b: 0 }] })
    ).toThrow(/not both/);
    expect(() => normalizeTextRangeFills({ start: 5, end: 5, r: 1, g: 1, b: 1 })).toThrow(/start < end/);
    expect(() => normalizeTextRangeFills({ start: 0, end: 2, r: 1, g: 1 } as any)).toThrow(/b must be between 0 and 1/);
    expect(() => normalizeTextRangeFills({ ranges: [{ start: 0, end: 2, r: 2, g: 0, b: 0 }] })).toThrow(
      /ranges\[0\]: r must be/
    );
    expect(() => normalizeTextRangeFills({ start: 0.5, end: 2, r: 0, g: 0, b: 0 })).toThrow(/integers/);
  });
});
