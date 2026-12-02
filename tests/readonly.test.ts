import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { loadConfig, type AppConfig } from "../src/config.js";
import { DirectClient } from "../src/direct/client.js";
import { MetricaClient } from "../src/metrica/client.js";
import { createServer } from "../src/server.js";
import { TOOL_CLASSIFICATION, type ToolClass } from "../src/tools/classification.js";
import { WebmasterClient } from "../src/webmaster/client.js";

const goldenDir = join("tests", "__golden__");
const updateGolden = process.env.UPDATE_GOLDEN === "1";

interface ToolSnapshot {
  name: string;
  annotations: Record<string, unknown>;
}

function snapshotTools(
  tools: ReadonlyArray<{ name: string; annotations?: Record<string, unknown> }>,
): ToolSnapshot[] {
  return tools
    .map((tool) => ({
      annotations: Object.fromEntries(
        Object.entries(tool.annotations ?? {}).sort(([left], [right]) => left.localeCompare(right)),
      ),
      name: tool.name,
    }))
    .sort((left, right) => left.name.localeCompare(right.name));
}

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith(".ts") ? [path] : [];
  });
}

function namesOf(tools: readonly ToolSnapshot[]): string[] {
  return tools.map((tool) => tool.name);
}

function classNames(toolClass: ToolClass): string[] {
  return Object.entries(TOOL_CLASSIFICATION)
    .filter(([, value]) => value === toolClass)
    .map(([name]) => name)
    .sort();
}

describe("read-only registry", () => {
  let storagePath = "";

  beforeAll(async () => {
    storagePath = join(await mkdtemp(join(tmpdir(), "yandex-seo-readonly-")), "store.json");
  });

  function config(environment: Record<string, string> = {}): AppConfig {
    return loadConfig({
      MONITOR_STORAGE_PATH: storagePath,
      YANDEX_DIRECT_TOKEN: "direct-token",
      YANDEX_HTTP_MAX_RETRIES: "0",
      YANDEX_METRICA_TOKEN: "metrica-token",
      YANDEX_WEBMASTER_TOKEN: "webmaster-token",
      ...environment,
    });
  }

  async function listTools(
    appConfig: AppConfig,
    fetchImpl?: typeof fetch,
  ): Promise<ToolSnapshot[]> {
    const created = createServer({
      config: appConfig,
      fetch:
        fetchImpl ??
        (async () => {
          throw new Error("unexpected fetch");
        }),
    });
    const client = new Client({ name: "readonly-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([client.connect(clientTransport), created.server.connect(serverTransport)]);
    try {
      return snapshotTools((await client.listTools()).tools);
    } finally {
      await Promise.all([client.close(), created.server.close()]);
    }
  }

  function expectGolden(fileName: string, tools: ToolSnapshot[]): void {
    const path = join(goldenDir, fileName);
    if (updateGolden) {
      mkdirSync(goldenDir, { recursive: true });
      writeFileSync(path, `${JSON.stringify(tools, null, 2)}\n`);
    }
    expect(tools).toEqual(JSON.parse(readFileSync(path, "utf8")) as ToolSnapshot[]);
  }

  const profiles = {
    stdio: {},
    http: { MCP_TRANSPORT: "http" },
    direct: { YANDEX_MCP_WRITE: "true", YANDEX_MCP_WRITE_SERVICES: "direct" },
    all: {
      YANDEX_MCP_CRAWLER: "true",
      YANDEX_MCP_LOCAL_STATE: "true",
      YANDEX_MCP_WRITE: "true",
      YANDEX_MCP_WRITE_SERVICES: "direct,metrica,webmaster",
    },
    history: {
      CRAWLER_HISTORY_WRITE_TOOLS_ENABLED: "true",
      YANDEX_MCP_CRAWLER: "true",
      YANDEX_MCP_LOCAL_STATE: "true",
      YANDEX_MCP_WRITE: "true",
      YANDEX_MCP_WRITE_SERVICES: "direct,metrica,webmaster",
    },
  } as const;

  it("matches the five tools/list profiles", async () => {
    const stdio = await listTools(config(profiles.stdio));
    const http = await listTools(config(profiles.http));
    const direct = await listTools(config(profiles.direct));
    const all = await listTools(config(profiles.all));
    const history = await listTools(config(profiles.history));

    expectGolden("stdio-default.json", stdio);
    expectGolden("http-default.json", http);
    expectGolden("write-direct.json", direct);
    expectGolden("write-all.json", all);
    expectGolden("write-all-history.json", history);

    expect(stdio).toHaveLength(100);
    expect(http).toHaveLength(91);
    expect(direct).toHaveLength(153);
    expect(all).toHaveLength(169);
    expect(history).toHaveLength(170);

    for (const tools of [stdio, http]) {
      expect(tools.filter((tool) => TOOL_CLASSIFICATION[tool.name]?.startsWith("write-"))).toEqual(
        [],
      );
    }
    expect(http.every((tool) => tool.annotations.readOnlyHint === true)).toBe(true);

    const added = namesOf(direct).filter((name) => !namesOf(stdio).includes(name));
    expect(added.sort()).toEqual(classNames("write-direct"));
    expect(added).toHaveLength(53);
    expect(added).toContain("direct_rpc");
    expect(namesOf(direct).some((name) => TOOL_CLASSIFICATION[name] === "write-metrica")).toBe(
      false,
    );
    expect(namesOf(direct).some((name) => TOOL_CLASSIFICATION[name] === "write-webmaster")).toBe(
      false,
    );

    expect(namesOf(history).sort()).toEqual(Object.keys(TOOL_CLASSIFICATION).sort());
    for (const name of ["crawler_compare_snapshots", "crawler_detect_regressions"]) {
      expect(TOOL_CLASSIFICATION[name]).toBe("read");
      expect(stdio.find((tool) => tool.name === name)?.annotations.readOnlyHint).toBe(true);
    }
  });

  it("reports the active mode from the tool and the capabilities resource", async () => {
    const created = createServer({
      config: config(),
      fetch: async () => {
        throw new Error("unexpected fetch");
      },
    });
    const client = new Client({ name: "readonly-capabilities", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([client.connect(clientTransport), created.server.connect(serverTransport)]);
    try {
      const result = await client.callTool({ name: "yandex_capabilities", arguments: {} });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toMatchObject({
        crawler: { enabled: true },
        localState: true,
        registeredTools: {
          crawler: 5,
          "local-state": 4,
          read: 91,
          "write-direct": 0,
          "write-metrica": 0,
          "write-webmaster": 0,
        },
        write: { enabled: false, services: [] },
      });
      expect(result.structuredContent).not.toHaveProperty("writeToolsEnabled");

      const resource = await client.readResource({ uri: "yandex://capabilities" });
      const body = JSON.parse(resource.contents[0]?.text ?? "") as Record<string, unknown>;
      expect(body).toMatchObject({
        crawler: { enabled: true },
        localState: true,
        registeredTools: { read: 91, "write-direct": 0, "write-metrica": 0, "write-webmaster": 0 },
        write: { enabled: false, services: [] },
      });
      expect(body).not.toHaveProperty("writeToolsEnabled");
    } finally {
      await Promise.all([client.close(), created.server.close()]);
    }
  });

  it("rejects disabled tools by name without calling fetch", async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error("fetch should not be called");
    });
    const created = createServer({
      config: config(),
      fetch: fetchMock as unknown as typeof fetch,
    });
    const client = new Client({ name: "readonly-call", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([client.connect(clientTransport), created.server.connect(serverTransport)]);
    try {
      const direct = await client.callTool({
        name: "direct_delete_campaigns",
        arguments: { ids: [1] },
      });
      const metrica = await client.callTool({
        name: "metrica_delete_counter",
        arguments: { confirm: true, counterId: 1 },
      });
      expect(direct.isError).toBe(true);
      expect(metrica.isError).toBe(true);
      expect(JSON.stringify(direct.content)).toContain("Tool direct_delete_campaigns not found");
      expect(JSON.stringify(metrica.content)).toContain("Tool metrica_delete_counter not found");
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      await Promise.all([client.close(), created.server.close()]);
    }
  });

  it("fails to build the server when a registered tool is unclassified", () => {
    const saved = TOOL_CLASSIFICATION.yandex_capabilities;
    delete TOOL_CLASSIFICATION.yandex_capabilities;
    try {
      expect(() => createServer({ config: config() })).toThrow(/yandex_capabilities/);
    } finally {
      TOOL_CLASSIFICATION.yandex_capabilities = saved!;
    }
  });

  it("registers tools only through the registry", () => {
    const offenders = sourceFiles("src").filter((file) => {
      if (file.endsWith(`${join("src", "tools", "registry.ts")}`)) return false;
      return readFileSync(file, "utf8").includes(".registerTool(");
    });
    expect(offenders).toEqual([]);
  });

  it("calls Direct get and refuses other methods before fetch", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/reports"))
        return new Response("CampaignId\n1\n", { status: 200 });
      return new Response('{"result":{"Campaigns":[]}}', { status: 200 });
    });
    const client = new DirectClient({
      allowWrite: false,
      fetch: fetchMock,
      maxRetries: 0,
      timeoutMs: 1_000,
      token: "direct-token",
    });
    await expect(client.rpc("campaigns", "add", {})).rejects.toThrow(/Direct are disabled/);
    await expect(client.rpc("campaigns", "delete", {})).rejects.toThrow(/Direct are disabled/);
    expect(fetchMock).not.toHaveBeenCalled();

    await client.rpc("campaigns", "get", { FieldNames: ["Id"] });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toMatchObject({ method: "get" });

    fetchMock.mockClear();
    await client.report({ FieldNames: ["CampaignId"], ReportName: "readonly" }, 10);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/json/v5/reports");
  });

  it("refuses Metrica and Webmaster writes and still allows reads", async () => {
    const metricaFetch = vi.fn(
      async () => new Response("{}", { headers: { "content-type": "application/json" } }),
    );
    const metrica = new MetricaClient({
      allowWrite: false,
      cacheTtlMs: 0,
      fetch: metricaFetch as unknown as typeof fetch,
      maxRetries: 0,
      timeoutMs: 1_000,
      token: "metrica-token",
    });
    await expect(metrica.createCounter({ name: "Example" })).rejects.toThrow(
      /Metrica are disabled/,
    );
    await expect(metrica.updateCounter(1, { name: "Example" })).rejects.toThrow(
      /Metrica are disabled/,
    );
    await expect(metrica.deleteCounter(1)).rejects.toThrow(/Metrica are disabled/);
    expect(metricaFetch).not.toHaveBeenCalled();
    await metrica.listCounters({ offset: 1, per_page: 1 });
    expect(metricaFetch.mock.calls[0]?.[1]?.method).toBe("GET");

    const webmasterFetch = vi.fn(async (input: URL | RequestInfo) => {
      const url = new URL(String(input));
      if (url.pathname === "/v4/user") {
        return new Response(JSON.stringify({ user_id: 7 }), {
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("{}", { headers: { "content-type": "application/json" } });
    });
    const webmaster = new WebmasterClient({
      allowWrite: false,
      cacheTtlMs: 0,
      fetch: webmasterFetch as unknown as typeof fetch,
      maxRetries: 0,
      timeoutMs: 1_000,
      token: "webmaster-token",
    });
    await expect(webmaster.addHost("https://example.com")).rejects.toThrow(
      /Webmaster are disabled/,
    );
    await expect(webmaster.deleteHost("https:example.com:443")).rejects.toThrow(
      /Webmaster are disabled/,
    );
    await expect(
      webmaster.requestRecrawl("https:example.com:443", "https://example.com/"),
    ).rejects.toThrow(/Webmaster are disabled/);
    expect(webmasterFetch).not.toHaveBeenCalled();

    await webmaster.getUser();
    expect(webmasterFetch.mock.calls[0]?.[1]?.method ?? "GET").toBe("GET");
    webmasterFetch.mockClear();
    await webmaster.getQueryAnalytics("https:example.com:443", { limit: 1 });
    const analytics = webmasterFetch.mock.calls.find(([, init]) => init?.method === "POST");
    expect(String(analytics?.[0])).toContain("/query-analytics/list");
  });

  it("serves direct_get as a fixed get and does not forward method", async () => {
    const fetchMock = vi.fn(
      async () => new Response('{"result":{"Campaigns":[]}}', { status: 200 }),
    );
    const created = createServer({
      config: config(),
      fetch: fetchMock,
    });
    const client = new Client({ name: "direct-get", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([client.connect(clientTransport), created.server.connect(serverTransport)]);
    try {
      const result = await client.callTool({
        name: "direct_get",
        arguments: { params: { FieldNames: ["Id"] }, service: "campaigns" },
      });
      expect(result.isError).not.toBe(true);
      expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
        "https://api.direct.yandex.com/json/v501/campaigns",
      );
      expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
        method: "get",
        params: { FieldNames: ["Id"] },
      });

      fetchMock.mockClear();
      let rejected = false;
      try {
        const extra = await client.callTool({
          name: "direct_get",
          arguments: { method: "delete", params: { FieldNames: ["Id"] }, service: "campaigns" },
        });
        rejected = extra.isError === true;
      } catch {
        rejected = true;
      }
      const methods = fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).method);
      expect(methods.every((method) => method === "get")).toBe(true);
      if (fetchMock.mock.calls.length === 0) expect(rejected).toBe(true);
    } finally {
      await Promise.all([client.close(), created.server.close()]);
    }
  });

  it("rejects unknown write services and services without the write switch", () => {
    expect(() => loadConfig({ YANDEX_MCP_WRITE_SERVICES: "direct,ads" })).toThrow(/Unknown/);
    expect(() =>
      loadConfig({ YANDEX_MCP_WRITE: "false", YANDEX_MCP_WRITE_SERVICES: "direct" }),
    ).toThrow(/YANDEX_MCP_WRITE=true/);
    expect(() => loadConfig({ YANDEX_MCP_WRITE_SERVICES: "metrica" })).toThrow(
      /YANDEX_MCP_WRITE=true/,
    );
  });

  it("defaults local state and crawler from the transport", () => {
    expect(loadConfig({})).toMatchObject({
      crawlerEnabled: true,
      localStateEnabled: true,
      transport: "stdio",
      writeEnabled: false,
      writeServices: [],
    });
    expect(loadConfig({ MCP_TRANSPORT: "http" })).toMatchObject({
      crawlerEnabled: false,
      localStateEnabled: false,
    });
    expect(
      loadConfig({
        MCP_TRANSPORT: "http",
        YANDEX_MCP_CRAWLER: "true",
        YANDEX_MCP_LOCAL_STATE: "true",
      }),
    ).toMatchObject({ crawlerEnabled: true, localStateEnabled: true });
    expect(
      loadConfig({
        MCP_TRANSPORT: "stdio",
        YANDEX_MCP_CRAWLER: "false",
        YANDEX_MCP_LOCAL_STATE: "false",
      }),
    ).toMatchObject({ crawlerEnabled: false, localStateEnabled: false });
  });
});
