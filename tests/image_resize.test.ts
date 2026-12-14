import { describe, expect, test } from "bun:test";
import { PNG } from "pngjs";
import jpeg from "jpeg-js";
import {
  applyOrientation,
  fitWithin,
  prepareImageForFigma,
  readImageInfo,
  resizeRgba,
} from "../src/talk_to_figma_mcp/image_resize";

function makePng(width: number, height: number, pixel: (x: number, y: number) => [number, number, number, number]) {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = pixel(x, y);
      const i = (y * width + x) * 4;
      png.data[i] = r;
      png.data[i + 1] = g;
      png.data[i + 2] = b;
      png.data[i + 3] = a;
    }
  }
  return PNG.sync.write(png);
}

function makeJpeg(width: number, height: number, pixel: (x: number, y: number) => [number, number, number]) {
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixel(x, y);
      const i = (y * width + x) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = 255;
    }
  }
  return jpeg.encode({ data, width, height }, 90).data;
}

// Inserts an EXIF APP1 segment with only an Orientation tag after the SOI marker.
function withExifOrientation(jpg: Buffer, orientation: number) {
  const tiff = Buffer.from([
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, // big-endian TIFF header, IFD at 8
    0x00, 0x01, // 1 entry
    0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, orientation, 0x00, 0x00, // Orientation SHORT
    0x00, 0x00, 0x00, 0x00, // next IFD
  ]);
  const body = Buffer.concat([Buffer.from("Exif\0\0", "binary"), tiff]);
  const len = body.length + 2;
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, len >> 8, len & 0xff]), body]);
  return Buffer.concat([jpg.subarray(0, 2), app1, jpg.subarray(2)]);
}

describe("readImageInfo", () => {
  test("reads PNG and JPEG sizes from the header", () => {
    expect(readImageInfo(makePng(7, 3, () => [0, 0, 0, 255]))).toEqual({ format: "png", width: 7, height: 3 });
    const info = readImageInfo(makeJpeg(17, 9, () => [10, 20, 30]));
    expect(info?.format).toBe("jpeg");
    expect(info?.width).toBe(17);
    expect(info?.height).toBe(9);
  });

  test("reads GIF and WEBP (VP8X) sizes, and EXIF orientation", () => {
    const gif = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x10, 0x27, 0x20, 0x00]);
    expect(readImageInfo(gif)).toEqual({ format: "gif", width: 10000, height: 32 });
    const webp = Buffer.alloc(30);
    webp.write("RIFF", 0, "ascii");
    webp.write("WEBPVP8X", 8, "ascii");
    webp.writeUIntLE(5000 - 1, 24, 3);
    webp.writeUIntLE(200 - 1, 27, 3);
    expect(readImageInfo(webp)).toEqual({ format: "webp", width: 5000, height: 200 });
    const rotated = withExifOrientation(makeJpeg(8, 4, () => [0, 0, 0]), 6);
    expect(readImageInfo(rotated)?.orientation).toBe(6);
  });

  test("returns null for unknown data", () => {
    expect(readImageInfo(Buffer.from("not an image"))).toBeNull();
  });
});

describe("fitWithin", () => {
  test("keeps small images and the aspect ratio of big ones", () => {
    expect(fitWithin(1290, 2796)).toEqual({ width: 1290, height: 2796 });
    expect(fitWithin(4096, 4096)).toEqual({ width: 4096, height: 4096 });
    expect(fitWithin(5000, 3000)).toEqual({ width: 4096, height: 2458 });
    expect(fitWithin(3000, 8192)).toEqual({ width: 1500, height: 4096 });
    expect(fitWithin(10000, 1)).toEqual({ width: 4096, height: 1 });
    expect(() => fitWithin(0, 10)).toThrow();
  });
});

describe("resizeRgba", () => {
  test("averages blocks of pixels", () => {
    // 4x2: left half red, right half blue -> 2x1: one red, one blue pixel
    const src = new Uint8Array(4 * 2 * 4);
    for (let y = 0; y < 2; y++)
      for (let x = 0; x < 4; x++) src.set(x < 2 ? [255, 0, 0, 255] : [0, 0, 255, 255], (y * 4 + x) * 4);
    expect(Array.from(resizeRgba(src, 4, 2, 2, 1))).toEqual([255, 0, 0, 255, 0, 0, 255, 255]);
  });

  test("transparent pixels don't darken the colour (premultiplied)", () => {
    const src = new Uint8Array([255, 255, 255, 255, 0, 0, 0, 0]); // white + fully transparent black
    expect(Array.from(resizeRgba(src, 2, 1, 1, 1))).toEqual([255, 255, 255, 128]);
  });
});

describe("applyOrientation", () => {
  test("orientation 6 rotates 90 degrees clockwise", () => {
    // 2x1: A B  ->  1x2: A on top, B below
    const A = [1, 1, 1, 255];
    const B = [2, 2, 2, 255];
    const out = applyOrientation(new Uint8Array([...A, ...B]), 2, 1, 6);
    expect(out.width).toBe(1);
    expect(out.height).toBe(2);
    expect(Array.from(out.data)).toEqual([...A, ...B]);
  });
});

describe("prepareImageForFigma", () => {
  test("passes images within 4096 px through unchanged", () => {
    const png = makePng(10, 20, () => [1, 2, 3, 255]);
    const r = prepareImageForFigma(png);
    expect(r.resized).toBe(false);
    expect(r.bytes.equals(png)).toBe(true);
    expect(r.original).toEqual({ width: 10, height: 20 });
    expect(r.sent).toEqual({ width: 10, height: 20 });
  });

  test("passes unknown data through untouched", () => {
    const r = prepareImageForFigma(Buffer.from("xyz"));
    expect(r.format).toBe("unknown");
    expect(r.resized).toBe(false);
  });

  test("downscales a PNG over the limit, keeping aspect and alpha", () => {
    // Use a small maxSide so the test stays fast; same code path as 4096.
    const png = makePng(500, 300, (x) => (x < 250 ? [255, 0, 0, 255] : [0, 0, 255, 128]));
    const r = prepareImageForFigma(png, 100);
    expect(r.resized).toBe(true);
    expect(r.format).toBe("png");
    expect(r.original).toEqual({ width: 500, height: 300 });
    expect(r.sent).toEqual({ width: 100, height: 60 });
    const out = PNG.sync.read(r.bytes);
    expect(out.width).toBe(100);
    expect(out.height).toBe(60);
    expect(Array.from(out.data.subarray(0, 4))).toEqual([255, 0, 0, 255]);
    const right = (10 * 100 + 99) * 4;
    expect(Array.from(out.data.subarray(right, right + 4))).toEqual([0, 0, 255, 128]);
  });

  test("downscales a real 5000x3000 PNG to 4096x2458", () => {
    const png = makePng(5000, 3000, (x, y) => [x % 256, y % 256, 128, 255]);
    const r = prepareImageForFigma(png);
    expect(r.original).toEqual({ width: 5000, height: 3000 });
    expect(r.sent).toEqual({ width: 4096, height: 2458 });
    expect(readImageInfo(r.bytes)).toEqual({ format: "png", width: 4096, height: 2458 });
  }, 60000);

  test("downscales a JPEG and bakes in the EXIF orientation", () => {
    // Stored 400x200, orientation 6 => displayed 200x400 (portrait)
    const jpg = withExifOrientation(makeJpeg(400, 200, () => [200, 100, 50]), 6);
    const r = prepareImageForFigma(jpg, 100);
    expect(r.original).toEqual({ width: 200, height: 400 });
    expect(r.sent).toEqual({ width: 50, height: 100 });
    expect(r.format).toBe("jpeg");
    const info = readImageInfo(r.bytes);
    expect(info?.width).toBe(50);
    expect(info?.height).toBe(100);
    expect(info?.orientation).toBeUndefined();
  });

  test("refuses GIF/WEBP over the limit with a clear message", () => {
    const gif = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x10, 0x27, 0x20, 0x00]);
    expect(() => prepareImageForFigma(gif)).toThrow(/10000x32 GIF, over Figma's 4096 px limit/);
  });
});
