// End-to-end for the new tool options: real relay + built MCP server + plugin
// code in a fake Figma. Checks tool registration, server-side param validation
// and the server-side image downscale for set_image_fill.
//
// Requires `bun run build` first (the `test` script does this).

import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { PNG } from "pngjs";
import path from "path";
import net from "net";
import { startFakeFigma } from "./helpers/fake_figma";
import { readImageInfo } from "../src/talk_to_figma_mcp/image_resize";

const ROOT = path.join(import.meta.dir, "..");

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => (port === 3055 ? freePort().then(resolve, reject) : resolve(port)));
    });
    srv.on("error", reject);
  });
}

async function waitFor<T>(fn: () => Promise<T | undefined> | T | undefined, ms = 20000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 50));
  }
}

let relay: ReturnType<typeof Bun.spawn>;
let port: number;

beforeAll(async () => {
  port = await freePort();
  relay = Bun.spawn(["bun", "run", path.join(ROOT, "src", "socket.ts")], {
    env: { ...process.env, PORT: String(port) },
    stdout: "ignore",
    stderr: "ignore",
  });
  await waitFor(async () => {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/`);
      return r.ok ? true : undefined;
    } catch {
      return undefined;
    }
  }, 10000);
});

afterAll(() => {
  relay?.kill();
});

async function startMcp(channel: string) {
  const client = new Client({ name: "e2e-known-limits", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: "node",
    args: [path.join(ROOT, "dist", "server.js"), `--port=${port}`],
    stderr: "ignore",
  });
  await client.connect(transport);
  await waitFor(async () => {
    const r: any = await client.callTool({ name: "join_channel", arguments: { channel } });
    return r.content[0].text.startsWith("Successfully joined") ? true : undefined;
  }, 10000);
  return client;
}

const text = (r: any) => r.content[0].text as string;

// Invalid params are rejected by the server (zod) before anything reaches Figma:
// depending on the SDK version that is a thrown error or an isError result.
async function callError(client: Client, name: string, args: any): Promise<string> {
  try {
    const r: any = await client.callTool({ name, arguments: args });
    return r.isError ? text(r) : `NOT AN ERROR: ${text(r)}`;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

describe("known limits end-to-end", () => {
  test("new tools are registered, validate params, and set_image_fill downscales", async () => {
    const fig = await startFakeFigma({
      pages: [{ id: "0:1", name: "Screens" }],
      currentPageId: "0:1",
      nodes: [{ id: "2:1", name: "Shot", pageId: "0:1" }],
      relayPort: port,
    });
    // Give the fake node fills and the fake Figma an image API.
    const node = fig.nodes.get("2:1");
    node.fills = [];
    const received: Uint8Array[] = [];
    fig.figma.base64Decode = (b64: string) => new Uint8Array(Buffer.from(b64, "base64"));
    fig.figma.createImage = (bytes: Uint8Array) => {
      received.push(bytes);
      const info = readImageInfo(bytes);
      if (!info || info.width > 4096 || info.height > 4096) throw new Error("Image is too large");
      return { hash: "hash-1", getSizeAsync: async () => ({ width: info.width, height: info.height }) };
    };

    const client = await startMcp(fig.channel);
    try {
      const tools = (await client.listTools()).tools;
      const byName = new Map(tools.map((t) => [t.name, t]));
      for (const name of ["set_rotation", "set_text_style", "set_text_range_fill"]) expect(byName.has(name)).toBe(true);
      const props = (name: string) => Object.keys((byName.get(name)!.inputSchema as any).properties);
      expect(props("create_text")).toEqual(expect.arrayContaining(["fontFamily", "fontStyle", "fontWeight", "pageId"]));
      expect(props("create_rectangle")).toContain("pageId");
      expect(props("create_frame")).toContain("pageId");
      expect(props("move_node")).toContain("absolute");
      expect(props("set_parent")).toContain("absolute");
      expect(props("clone_node")).toEqual(expect.arrayContaining(["parentId", "x", "y", "absolute"]));
      expect(props("set_text_style")).toEqual(
        expect.arrayContaining(["fontFamily", "fontStyle", "fontSize", "lineHeight", "letterSpacing", "textAlign"])
      );
      // New params stay optional: the old required lists are unchanged.
      expect((byName.get("move_node")!.inputSchema as any).required.sort()).toEqual(["nodeId", "x", "y"]);
      expect((byName.get("clone_node")!.inputSchema as any).required).toEqual(["nodeId"]);
      expect((byName.get("create_text")!.inputSchema as any).required.sort()).toEqual(["text", "x", "y"]);

      // Server-side validation
      expect(await callError(client, "set_rotation", { nodeId: "2:1" })).toMatch(/degrees/);
      expect(await callError(client, "set_text_style", { nodeId: "2:1", textAlign: "MIDDLE" })).toMatch(/textAlign|enum|Invalid/i);
      expect(
        text(await client.callTool({ name: "set_text_style", arguments: { nodeId: "2:1", lineHeight: "tall" } }))
      ).toMatch(/Error setting text style: lineHeight must be/);
      expect(
        text(
          await client.callTool({
            name: "set_text_range_fill",
            arguments: { nodeId: "2:1", start: 0, end: 2, r: 1, g: 0, b: 0, ranges: [{ start: 0, end: 1, r: 0, g: 0, b: 0 }] },
          })
        )
      ).toMatch(/Error setting text range fill: Pass either/);
      expect(
        text(await client.callTool({ name: "set_text_range_fill", arguments: { nodeId: "2:1", start: 3, end: 3, r: 1, g: 0, b: 0 } }))
      ).toMatch(/start < end|Error/);
      // A valid range request reaches the plugin, which rejects a non-text node.
      expect(
        text(await client.callTool({ name: "set_text_range_fill", arguments: { nodeId: "2:1", start: 0, end: 1, r: 1, g: 0, b: 0 } }))
      ).toMatch(/not TEXT/);

      // Oversized PNG: downscaled on the server, sizes reported.
      const png = new PNG({ width: 4200, height: 100 });
      png.data.fill(200);
      const big = PNG.sync.write(png);
      const r = text(
        await client.callTool({
          name: "set_image_fill",
          arguments: { nodeId: "2:1", imageBase64: big.toString("base64") },
        })
      );
      expect(r).toContain("downscaled from 4200x100 to 4096x98 PNG");
      expect(r).toContain("(4096x98)");
      expect(readImageInfo(received[0])).toEqual({ format: "png", width: 4096, height: 98 });
      expect(node.fills[0]).toMatchObject({ type: "IMAGE", imageHash: "hash-1" });

      // Small image: sent unchanged.
      const small = PNG.sync.write(Object.assign(new PNG({ width: 10, height: 10 }), {}));
      const r2 = text(
        await client.callTool({ name: "set_image_fill", arguments: { nodeId: "2:1", imageBase64: small.toString("base64") } })
      );
      expect(r2).toContain("original 10x10, sent unchanged");
      expect(Buffer.from(received[1]).equals(small)).toBe(true);
    } finally {
      await client.close();
      fig.disconnect();
    }
  }, 60000);
});
