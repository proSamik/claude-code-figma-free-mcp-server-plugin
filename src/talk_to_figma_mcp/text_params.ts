// Parameter parsing for the text tools (set_text_style, set_text_range_fill).
// Kept out of server.ts so it can be unit tested without a Figma connection.

export type FigmaLineHeight =
  | { unit: "AUTO" }
  | { unit: "PIXELS" | "PERCENT"; value: number };

export type FigmaLetterSpacing = { unit: "PIXELS" | "PERCENT"; value: number };

export interface RgbaColor {
  r: number;
  g: number;
  b: number;
  a?: number;
}

export interface TextRangeFill {
  start: number;
  end: number;
  color: { r: number; g: number; b: number; a: number };
}

function parseLength(value: number | string, name: string, allowAuto: boolean) {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`${name} must be a finite number`);
    return { unit: "PIXELS" as const, value };
  }
  const text = String(value).trim();
  if (allowAuto && /^auto$/i.test(text)) return { unit: "AUTO" as const };
  const match = /^(-?\d+(?:\.\d+)?)\s*(px|%)?$/i.exec(text);
  if (!match) {
    throw new Error(
      `${name} must be a number (px), "<n>px", "<n>%"${allowAuto ? ' or "AUTO"' : ""}; got "${value}"`
    );
  }
  const num = parseFloat(match[1]);
  return { unit: match[2] === "%" ? ("PERCENT" as const) : ("PIXELS" as const), value: num };
}

/** 32 -> 32 px, "32px" -> 32 px, "120%" -> 120 %, "AUTO" -> auto. */
export function parseLineHeight(value: number | string): FigmaLineHeight {
  const parsed = parseLength(value, "lineHeight", true);
  if (parsed.unit !== "AUTO" && parsed.value <= 0) throw new Error("lineHeight must be greater than 0");
  return parsed;
}

/** 1.5 -> 1.5 px, "-2%" -> -2 % of the font size. */
export function parseLetterSpacing(value: number | string): FigmaLetterSpacing {
  return parseLength(value, "letterSpacing", false) as FigmaLetterSpacing;
}

function checkColor(c: RgbaColor, where: string) {
  for (const key of ["r", "g", "b"] as const) {
    const v = c[key];
    if (typeof v !== "number" || !(v >= 0 && v <= 1)) throw new Error(`${where}: ${key} must be between 0 and 1`);
  }
  if (c.a !== undefined && !(c.a >= 0 && c.a <= 1)) throw new Error(`${where}: a must be between 0 and 1`);
}

/**
 * Normalises set_text_range_fill input: either one range (start, end, r, g, b, a)
 * or a list of ranges, never both. Each range needs 0 <= start < end.
 */
export function normalizeTextRangeFills(params: {
  start?: number;
  end?: number;
  r?: number;
  g?: number;
  b?: number;
  a?: number;
  ranges?: Array<{ start: number; end: number } & RgbaColor>;
}): TextRangeFill[] {
  const single = [params.start, params.end, params.r, params.g, params.b].some((v) => v !== undefined);
  const hasList = Array.isArray(params.ranges) && params.ranges.length > 0;
  if (single && hasList) throw new Error("Pass either start/end/r/g/b or ranges, not both");
  if (!single && !hasList) throw new Error("Pass start, end, r, g, b (one range) or ranges (a list)");
  const list = hasList
    ? params.ranges!
    : [{ start: params.start!, end: params.end!, r: params.r!, g: params.g!, b: params.b!, a: params.a }];
  return list.map((range, i) => {
    const where = hasList ? `ranges[${i}]` : "range";
    if (!Number.isInteger(range.start) || !Number.isInteger(range.end)) {
      throw new Error(`${where}: start and end must be integers`);
    }
    if (range.start < 0 || range.end <= range.start) {
      throw new Error(`${where}: need 0 <= start < end (got ${range.start}..${range.end})`);
    }
    checkColor(range, where);
    return {
      start: range.start,
      end: range.end,
      color: { r: range.r, g: range.g, b: range.b, a: range.a ?? 1 },
    };
  });
}
