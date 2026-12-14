// Server-side image preparation for set_image_fill.
// Figma's createImage rejects images larger than 4096 px on either side, so PNG and
// JPEG images over that are downscaled here (aspect kept) before they are sent to
// the plugin. Pure JS (pngjs + jpeg-js) so the server still bundles into one file.

import { PNG } from "pngjs";
import jpeg from "jpeg-js";

export const FIGMA_MAX_IMAGE_SIDE = 4096;
// Keep well under the websocket relay's default 16MB frame limit (base64 chars).
export const MAX_RELAY_BASE64_LENGTH = 12 * 1024 * 1024;

export type ImageFormat = "png" | "jpeg" | "gif" | "webp";

export interface ImageSize {
  width: number;
  height: number;
}

export interface ImageInfo extends ImageSize {
  format: ImageFormat;
  /** EXIF orientation (JPEG only, 1-8; 1 = as stored). */
  orientation?: number;
}

export interface PreparedImage {
  bytes: Buffer;
  format: ImageFormat | "unknown";
  /** Size as displayed (EXIF orientation applied), null if the format is unknown. */
  original: ImageSize | null;
  /** Size of the image that is sent to Figma. */
  sent: ImageSize | null;
  resized: boolean;
}

function readUInt16(buf: Uint8Array, offset: number, littleEndian: boolean): number {
  return littleEndian
    ? buf[offset] | (buf[offset + 1] << 8)
    : (buf[offset] << 8) | buf[offset + 1];
}

function readUInt32(buf: Uint8Array, offset: number, littleEndian: boolean): number {
  return littleEndian
    ? (buf[offset] | (buf[offset + 1] << 8) | (buf[offset + 2] << 16) | (buf[offset + 3] << 24)) >>> 0
    : ((buf[offset] << 24) | (buf[offset + 1] << 16) | (buf[offset + 2] << 8) | buf[offset + 3]) >>> 0;
}

/** EXIF orientation from a JPEG APP1 segment body (starting at "Exif\0\0"). */
function readExifOrientation(buf: Uint8Array, start: number, end: number): number | undefined {
  const tiff = start + 6;
  if (tiff + 8 > end) return undefined;
  const little = buf[tiff] === 0x49 && buf[tiff + 1] === 0x49;
  const big = buf[tiff] === 0x4d && buf[tiff + 1] === 0x4d;
  if (!little && !big) return undefined;
  const ifd = tiff + readUInt32(buf, tiff + 4, little);
  if (ifd + 2 > end) return undefined;
  const count = readUInt16(buf, ifd, little);
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > end) return undefined;
    if (readUInt16(buf, entry, little) === 0x0112) {
      const value = readUInt16(buf, entry + 8, little);
      return value >= 1 && value <= 8 ? value : undefined;
    }
  }
  return undefined;
}

/** Reads the format and pixel size from the file header, without decoding. */
export function readImageInfo(buf: Uint8Array): ImageInfo | null {
  if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { format: "png", width: readUInt32(buf, 16, false), height: readUInt32(buf, 20, false) };
  }
  if (buf.length >= 10 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) {
    return { format: "gif", width: readUInt16(buf, 6, true), height: readUInt16(buf, 8, true) };
  }
  if (
    buf.length >= 30 &&
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
  ) {
    const chunk = String.fromCharCode(buf[12], buf[13], buf[14], buf[15]);
    if (chunk === "VP8X") {
      const w = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
      const h = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
      return { format: "webp", width: w, height: h };
    }
    if (chunk === "VP8 ") {
      return { format: "webp", width: readUInt16(buf, 26, true) & 0x3fff, height: readUInt16(buf, 28, true) & 0x3fff };
    }
    if (chunk === "VP8L") {
      const b = readUInt32(buf, 21, true);
      return { format: "webp", width: (b & 0x3fff) + 1, height: ((b >>> 14) & 0x3fff) + 1 };
    }
    return null;
  }
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2;
    let orientation: number | undefined;
    while (offset + 4 <= buf.length) {
      if (buf[offset] !== 0xff) return null;
      const marker = buf[offset + 1];
      if (marker === 0xff) {
        offset++;
        continue;
      }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset += 2;
        continue;
      }
      const length = readUInt16(buf, offset + 2, false);
      const body = offset + 4;
      if (
        marker === 0xe1 && body + 6 <= buf.length &&
        buf[body] === 0x45 && buf[body + 1] === 0x78 && buf[body + 2] === 0x69 && buf[body + 3] === 0x66
      ) {
        orientation = readExifOrientation(buf, body, Math.min(buf.length, offset + 2 + length));
      }
      // SOF0..SOF15, except DHT (C4), JPG (C8) and DAC (CC)
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        if (body + 5 > buf.length) return null;
        return {
          format: "jpeg",
          height: readUInt16(buf, body + 1, false),
          width: readUInt16(buf, body + 3, false),
          orientation,
        };
      }
      offset += 2 + length;
    }
    return null;
  }
  return null;
}

/** Target size that fits within maxSide on both sides, keeping the aspect ratio. */
export function fitWithin(width: number, height: number, maxSide = FIGMA_MAX_IMAGE_SIDE): ImageSize {
  if (!(width > 0) || !(height > 0)) throw new Error(`Invalid image size ${width}x${height}`);
  if (width <= maxSide && height <= maxSide) return { width, height };
  const scale = Math.min(maxSide / width, maxSide / height);
  return {
    width: Math.max(1, Math.min(maxSide, Math.round(width * scale))),
    height: Math.max(1, Math.min(maxSide, Math.round(height * scale))),
  };
}

// Area-average weights for one axis: output pixel i covers source [i*s, (i+1)*s).
function axisWeights(src: number, dst: number) {
  const scale = src / dst;
  const start = new Int32Array(dst);
  const count = new Int32Array(dst);
  const weights: number[] = [];
  const offset = new Int32Array(dst);
  for (let i = 0; i < dst; i++) {
    const a = i * scale;
    const b = Math.min(src, (i + 1) * scale);
    const first = Math.floor(a);
    const last = Math.min(src - 1, Math.ceil(b) - 1);
    start[i] = first;
    count[i] = last - first + 1;
    offset[i] = weights.length;
    for (let j = first; j <= last; j++) {
      weights.push((Math.min(b, j + 1) - Math.max(a, j)) / (b - a));
    }
  }
  return { start, count, offset, weights: Float64Array.from(weights) };
}

/**
 * Downscales RGBA pixels with an area-average (box) filter, alpha-premultiplied so
 * transparent pixels don't bleed dark edges. Streams row by row to keep memory low.
 */
export function resizeRgba(
  data: Uint8Array,
  width: number,
  height: number,
  newWidth: number,
  newHeight: number
): Uint8Array {
  if (data.length < width * height * 4) throw new Error("RGBA buffer is smaller than width*height*4");
  const xw = axisWeights(width, newWidth);
  const yw = axisWeights(height, newHeight);
  const out = new Uint8Array(newWidth * newHeight * 4);
  const acc = new Float64Array(newWidth * 4);
  const rowCache = new Map<number, Float64Array>();

  // One source row, premultiplied and resampled horizontally to newWidth.
  const horizontalRow = (y: number): Float64Array => {
    const cached = rowCache.get(y);
    if (cached) return cached;
    const row = new Float64Array(newWidth * 4);
    const base = y * width * 4;
    for (let i = 0; i < newWidth; i++) {
      let r = 0, g = 0, b = 0, a = 0;
      const s = xw.start[i];
      const o = xw.offset[i];
      for (let k = 0; k < xw.count[i]; k++) {
        const p = base + (s + k) * 4;
        const w = xw.weights[o + k];
        const alpha = data[p + 3] * w;
        r += data[p] * alpha;
        g += data[p + 1] * alpha;
        b += data[p + 2] * alpha;
        a += alpha;
      }
      row[i * 4] = r;
      row[i * 4 + 1] = g;
      row[i * 4 + 2] = b;
      row[i * 4 + 3] = a;
    }
    rowCache.set(y, row);
    return row;
  };

  for (let j = 0; j < newHeight; j++) {
    acc.fill(0);
    const s = yw.start[j];
    const o = yw.offset[j];
    for (let k = 0; k < yw.count[j]; k++) {
      const row = horizontalRow(s + k);
      const w = yw.weights[o + k];
      for (let i = 0; i < acc.length; i++) acc[i] += row[i] * w;
    }
    // Rows before the current window are never needed again.
    for (const key of rowCache.keys()) if (key < s + yw.count[j] - 1) rowCache.delete(key);
    const outBase = j * newWidth * 4;
    for (let i = 0; i < newWidth; i++) {
      const a = acc[i * 4 + 3];
      const p = outBase + i * 4;
      if (a > 0) {
        out[p] = Math.min(255, Math.round(acc[i * 4] / a));
        out[p + 1] = Math.min(255, Math.round(acc[i * 4 + 1] / a));
        out[p + 2] = Math.min(255, Math.round(acc[i * 4 + 2] / a));
      }
      out[p + 3] = Math.min(255, Math.round(a));
    }
  }
  return out;
}

/** Bakes an EXIF orientation (2-8) into RGBA pixels, since the re-encoded JPEG has no EXIF. */
export function applyOrientation(
  data: Uint8Array,
  width: number,
  height: number,
  orientation: number
): { data: Uint8Array; width: number; height: number } {
  if (!orientation || orientation === 1) return { data, width, height };
  const swap = orientation >= 5;
  const w = swap ? height : width;
  const h = swap ? width : height;
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let nx: number, ny: number;
      switch (orientation) {
        case 2: nx = width - 1 - x; ny = y; break;
        case 3: nx = width - 1 - x; ny = height - 1 - y; break;
        case 4: nx = x; ny = height - 1 - y; break;
        case 5: nx = y; ny = x; break;
        case 6: nx = height - 1 - y; ny = x; break;
        case 7: nx = height - 1 - y; ny = width - 1 - x; break;
        case 8: nx = y; ny = width - 1 - x; break;
        default: nx = x; ny = y;
      }
      const src = (y * width + x) * 4;
      const dst = (ny * w + nx) * 4;
      out[dst] = data[src];
      out[dst + 1] = data[src + 1];
      out[dst + 2] = data[src + 2];
      out[dst + 3] = data[src + 3];
    }
  }
  return { data: out, width: w, height: h };
}

function isOpaque(data: Uint8Array): boolean {
  for (let i = 3; i < data.length; i += 4) if (data[i] !== 255) return false;
  return true;
}

/**
 * Returns image bytes Figma will accept: unchanged when within maxSide, otherwise a
 * downscaled PNG (or JPEG for JPEG input) that keeps the aspect ratio.
 * GIF and WEBP over the limit can't be decoded here and throw a clear error.
 */
export function prepareImageForFigma(input: Uint8Array, maxSide = FIGMA_MAX_IMAGE_SIDE): PreparedImage {
  const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  const info = readImageInfo(bytes);
  if (!info) return { bytes, format: "unknown", original: null, sent: null, resized: false };

  const swap = info.format === "jpeg" && (info.orientation ?? 1) >= 5;
  const original = swap ? { width: info.height, height: info.width } : { width: info.width, height: info.height };
  if (original.width <= maxSide && original.height <= maxSide) {
    return { bytes, format: info.format, original, sent: { ...original }, resized: false };
  }
  if (info.format !== "png" && info.format !== "jpeg") {
    throw new Error(
      `Image is ${original.width}x${original.height} ${info.format.toUpperCase()}, over Figma's ${maxSide} px limit; ` +
        "only PNG and JPEG are downscaled automatically, so convert or downscale it first"
    );
  }

  let rgba: Uint8Array;
  let width = info.width;
  let height = info.height;
  if (info.format === "png") {
    const png = PNG.sync.read(bytes);
    rgba = png.data;
    width = png.width;
    height = png.height;
  } else {
    const decoded = jpeg.decode(bytes, {
      useTArray: true,
      formatAsRGBA: true,
      maxResolutionInMP: 1000,
      maxMemoryUsageInMB: 4096,
    });
    rgba = decoded.data;
    width = decoded.width;
    height = decoded.height;
  }

  // Resize in stored orientation, then bake the EXIF orientation in.
  const target = fitWithin(original.width, original.height, maxSide);
  const storedTarget = swap ? { width: target.height, height: target.width } : target;
  let resized = resizeRgba(rgba, width, height, storedTarget.width, storedTarget.height);
  let outW = storedTarget.width;
  let outH = storedTarget.height;
  if (info.format === "jpeg" && info.orientation && info.orientation !== 1) {
    const oriented = applyOrientation(resized, outW, outH, info.orientation);
    resized = oriented.data;
    outW = oriented.width;
    outH = oriented.height;
  }

  let outBytes: Buffer;
  let outFormat: ImageFormat = info.format;
  if (info.format === "jpeg") {
    outBytes = jpeg.encode({ data: resized, width: outW, height: outH }, 90).data;
  } else {
    outBytes = PNG.sync.write({ width: outW, height: outH, data: Buffer.from(resized) } as any);
    // A big opaque PNG can still be too large for the relay; JPEG is much smaller.
    if (Math.ceil(outBytes.length / 3) * 4 > MAX_RELAY_BASE64_LENGTH && isOpaque(resized)) {
      outBytes = jpeg.encode({ data: resized, width: outW, height: outH }, 90).data;
      outFormat = "jpeg";
    }
  }
  return { bytes: outBytes, format: outFormat, original, sent: { width: outW, height: outH }, resized: true };
}
