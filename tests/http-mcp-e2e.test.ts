import type { AddressInfo } from "node:net";
import type { ServerType } from "@hono/node-server";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppConfig } from "../src/config.js";
import { createServer } from "../src/server.js";
import { startHttpTransport } from "../src/transports/http.js";

const bearerToken = "static-bearer-token";
const logs: string[] = [];

function record(value: unknown): void {
  if (value instanceof Error) {
    logs.push(value.stack ?? value.message);
    return;
  }
  logs.push(typeof value === "string" ? value : String(value));
}

const baseConfig: AppConfig = {
  httpTimeoutMs: 1000,
  httpMaxRetries: 0,
  maxResultRows: 100,
  maxResultBytes: 100_000,
  transport: "http",
  httpHost: "127.0.0.1",
  httpPort: 0,
  writeEnabled: false,
  writeServices: [],
  localStateEnabled: false,
  crawlerEnabled: false,
};

describe("HTTP MCP endpoint", () => {
  const cleanups: Array<() => Promise<void>> = [];
  const fetchStub = vi.fn<typeof fetch>(async () => {
    throw new Error("unexpected Yandex network call");
  });

  afterEach(async () => {
    await Promise.allSettled(cleanups.splice(0).map((cleanup) => cleanup()));
    expect(logs.join("\n")).not.toContain("ERR_HTTP_HEADERS_SENT");
    logs.length = 0;
    vi.restoreAllMocks();
    fetchStub.mockClear();
  });

  function captureConsole(): void {
    const stderrWrite = process.stderr.write.bind(process.stderr);
    vi.spyOn(process.stderr, "write").mockImplementation((chunk, encoding, callback) => {
      record(chunk);
      return stderrWrite(chunk, encoding as never, callback as never);
    });
    const consoleError = console.error.bind(console);
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      record(
        args
          .map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg)))
          .join(" "),
      );
      consoleError(...args);
    });
  }

  async function listen(
    overrides: Partial<AppConfig> = {},
    transportOptions?: Parameters<typeof startHttpTransport>[2],
  ): Promise<{ url: URL; httpServer: ServerType }> {
    captureConsole();
    const directory = await mkdtemp(join(tmpdir(), "yandex-seo-http-"));
    const config: AppConfig = {
      ...baseConfig,
      monitorStoragePath: join(directory, "store.json"),
      ...overrides,
    };
    const created = createServer({ config, fetch: fetchStub });
    const httpServer = await startHttpTransport(created, config, transportOptions);
    cleanups.push(
      () =>
        new Promise<void>((resolve, reject) => {
          httpServer.close((error) => (error ? reject(error) : resolve()));
        }),
      () => created.server.close(),
    );
    const address = httpServer.address() as AddressInfo;
    return { url: new URL(`http://127.0.0.1:${address.port}/mcp`), httpServer };
  }

  async function withClient(
    url: URL,
    run: (client: Client) => Promise<void>,
    headers?: Record<string, string>,
  ): Promise<void> {
    const client = new Client({ name: "http-e2e", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(
      url,
      headers ? { requestInit: { headers } } : {},
    );
    await client.connect(transport);
    try {
      await run(client);
    } finally {
      await client.close();
    }
  }

  async function callCapabilities(client: Client, times: number): Promise<void> {
    for (let index = 0; index < times; index += 1) {
      const result = await client.callTool({ name: "yandex_capabilities", arguments: {} });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toMatchObject({
        services: { metrica: { configured: false } },
      });
    }
  }

  async function session(url: URL, calls: number, headers?: Record<string, string>): Promise<void> {
    await withClient(
      url,
      async (client) => {
        const listed = await client.listTools();
        expect(listed.tools.some((tool) => tool.name === "yandex_capabilities")).toBe(true);
        await callCapabilities(client, calls);
      },
      headers,
    );
  }

  it("serves many tools/call requests on one client after initialize", async () => {
    const { url } = await listen();
    await session(url, 50);
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it("serves two clients at the same time", async () => {
    const { url } = await listen();
    await Promise.all([session(url, 1), session(url, 1)]);
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it("serves 20 clients in parallel", async () => {
    const { url } = await listen();
    await Promise.all(Array.from({ length: 20 }, () => session(url, 1)));
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it("requires the static bearer token", async () => {
    const { url } = await listen({ mcpBearerToken: bearerToken });
    const missing = await postInitialize(url);
    expect(missing.status).toBe(401);
    await expect(missing.json()).resolves.toEqual({ error: "authentication_required" });

    const wrong = await postInitialize(url, "wrong-bearer-token");
    expect(wrong.status).toBe(401);
    await expect(wrong.json()).resolves.toEqual({ error: "authentication_required" });

    await session(url, 5, { authorization: `Bearer ${bearerToken}` });
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it("rejects GET and DELETE on /mcp", async () => {
    const { url } = await listen();
    const getResponse = await fetch(url, { method: "GET" });
    expect(getResponse.status).toBe(405);
    expect(getResponse.headers.get("allow")).toBe("POST");
    await expect(getResponse.json()).resolves.toEqual({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Method not allowed" },
      id: null,
    });

    const deleteResponse = await fetch(url, { method: "DELETE" });
    expect(deleteResponse.status).toBe(405);
    expect(deleteResponse.headers.get("allow")).toBe("POST");
    await expect(deleteResponse.json()).resolves.toEqual({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Method not allowed" },
      id: null,
    });
  });

  it("does not keep McpServer instances after 1000 posts", async () => {
    const { url } = await listen({ httpRateLimitPerMinute: 10_000 });
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "yandex_capabilities", arguments: {} },
    });
    const { getOpenMcpServerCount } = await import("../src/transports/http.js");
    let peak = 0;
    for (let index = 0; index < 1000; index += 1) {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
        },
        body,
      });
      expect(response.status).toBe(200);
      await response.arrayBuffer();
      peak = Math.max(peak, getOpenMcpServerCount());
    }
    await waitFor(() => getOpenMcpServerCount() === 0);
    expect(getOpenMcpServerCount()).toBe(0);
    expect(peak).toBeLessThan(5);
  }, 120_000);

  it("returns a JSON-RPC internal error without the exception text", async () => {
    const marker = "boom-marker-not-for-clients";
    const frame = "at hiddenFrame (secret-frame.ts:1:1)";
    const { url } = await listen(
      {},
      {
        createMcpServer() {
          const error = new Error(marker);
          error.stack = `${marker}\n${frame}`;
          throw error;
        },
      },
    );
    const response = await fetch(url, {
      method: "POST",
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: { name: "yandex_capabilities", arguments: {} },
      }),
    });
    const text = await response.text();
    expect(response.status).toBe(500);
    expect(JSON.parse(text)).toEqual({
      jsonrpc: "2.0",
      error: { code: -32603, message: "Internal server error" },
      id: null,
    });
    expect(text).not.toContain(marker);
    expect(text).not.toContain(frame);
    expect(text).not.toContain("secret-frame");
  });
});

async function postInitialize(url: URL, token?: string): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "http-e2e", version: "1.0.0" },
      },
    }),
  });
}

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("timed out waiting for open MCP servers to close");
}
