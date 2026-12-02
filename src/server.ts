import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ActionStore } from "./actions/store.js";
import { registerActionTools } from "./actions/tools.js";
import { serviceWritesAllowed, type AppConfig } from "./config.js";
import { DirectClient } from "./direct/client.js";
import { registerDirectTools } from "./direct/tools.js";
import { SeoCrawler } from "./crawler/crawler.js";
import { CrawlSnapshotStore } from "./crawler/snapshot-store.js";
import { registerCrawlerTools } from "./crawler/tools.js";
import type { HostResolver } from "./crawler/types.js";
import { registerQueryIntelligenceTools } from "./intelligence/tools.js";
import { SeoChangeStore } from "./impact/change-store.js";
import { registerSeoImpactTools } from "./impact/tools.js";
import { MetricaClient } from "./metrica/client.js";
import { registerMetricaTools } from "./metrica/tools.js";
import { registerMcpContent } from "./mcp/content.js";
import { MonitoringStore } from "./monitoring/store.js";
import { registerMonitoringTools } from "./monitoring/tools.js";
import { registerSeoTools } from "./seo/tools.js";
import { safeError } from "./shared/errors.js";
import { handleTool } from "./shared/result.js";
import { createToolRegistry } from "./tools/registry.js";
import { WebmasterClient } from "./webmaster/client.js";
import { registerWebmasterTools } from "./webmaster/tools.js";
import { WordstatClient } from "./wordstat/client.js";
import { registerWordstatTools } from "./wordstat/tools.js";

export interface ServerRuntimeOptions {
  fetch?: typeof globalThis.fetch;
  resolveHost?: HostResolver;
}

export interface ServerDependencies extends ServerRuntimeOptions {
  config: AppConfig;
}

export interface ServerDeps {
  metrica: MetricaClient;
  webmaster: WebmasterClient;
  direct: DirectClient;
  wordstat: WordstatClient;
  monitoring: MonitoringStore;
  crawler: SeoCrawler;
  crawlSnapshots: CrawlSnapshotStore;
  seoChanges: SeoChangeStore;
  actions: ActionStore;
}

export interface YandexSeoServer extends ServerDeps {
  server: McpServer;
}

const runtimeOptions = new WeakMap<ServerDeps, ServerRuntimeOptions>();

function apiClientOptions(config: AppConfig, options: ServerRuntimeOptions) {
  return {
    timeoutMs: config.httpTimeoutMs,
    maxRetries: config.httpMaxRetries,
    ...(config.httpMaxConcurrency !== undefined
      ? { maxConcurrency: config.httpMaxConcurrency }
      : {}),
    ...(config.httpCacheTtlMs !== undefined ? { cacheTtlMs: config.httpCacheTtlMs } : {}),
    ...(options.fetch ? { fetch: options.fetch } : {}),
  };
}

function createApiClients(config: AppConfig, options: ServerRuntimeOptions) {
  const clientOptions = apiClientOptions(config, options);
  const metrica = new MetricaClient({
    ...clientOptions,
    allowWrite: serviceWritesAllowed(config, "metrica"),
    ...(config.metricaToken ? { token: config.metricaToken } : {}),
  });
  const webmaster = new WebmasterClient({
    ...clientOptions,
    allowWrite: serviceWritesAllowed(config, "webmaster"),
    ...(config.webmasterToken ? { token: config.webmasterToken } : {}),
  });
  const direct = new DirectClient({
    ...clientOptions,
    allowWrite: serviceWritesAllowed(config, "direct"),
    maxConcurrency: Math.min(config.httpMaxConcurrency ?? 2, 2),
    ...(config.directToken ? { token: config.directToken } : {}),
    ...(config.directClientLogin ? { clientLogin: config.directClientLogin } : {}),
    sandbox: config.directSandbox ?? false,
  });
  const wordstat = new WordstatClient(clientOptions, config.wordstat);
  return { metrica, webmaster, direct, wordstat };
}

export function createServerDeps(
  config: AppConfig,
  options: ServerRuntimeOptions = {},
): ServerDeps {
  const storagePath = config.monitorStoragePath ?? ".yandex-seo-monitor.json";
  const deps: ServerDeps = {
    ...createApiClients(config, options),
    monitoring: new MonitoringStore(storagePath, config.monitorRetentionDays ?? 90),
    crawler: new SeoCrawler({
      ...(options.fetch ? { fetch: options.fetch } : {}),
      ...(options.resolveHost ? { resolveHost: options.resolveHost } : {}),
    }),
    crawlSnapshots: new CrawlSnapshotStore(
      storagePath,
      {
        maxAgeDays: config.crawlerSnapshotRetentionDays ?? 90,
        maxRunsPerTarget: config.crawlerSnapshotMaxRuns ?? 100,
      },
      config.crawlerSnapshotQueryDenylist,
    ),
    seoChanges: new SeoChangeStore(storagePath, config.crawlerSnapshotQueryDenylist),
    actions: new ActionStore(storagePath),
  };
  runtimeOptions.set(deps, options);
  return deps;
}

export function createProfileDeps(base: ServerDeps, profileConfig: AppConfig): ServerDeps {
  const options = runtimeOptions.get(base) ?? {};
  const clients = createApiClients(profileConfig, options);
  return {
    metrica: clients.metrica,
    webmaster: clients.webmaster,
    direct: clients.direct,
    wordstat: clients.wordstat,
    monitoring: base.monitoring,
    crawler: base.crawler,
    crawlSnapshots: base.crawlSnapshots,
    seoChanges: base.seoChanges,
    actions: base.actions,
  };
}

export function buildMcpServer(config: AppConfig, deps: ServerDeps): McpServer {
  const server = new McpServer({
    name: "yandex-seo-mcp",
    version: "1.4.1",
  });
  const {
    metrica,
    webmaster,
    direct,
    wordstat,
    monitoring,
    crawler,
    crawlSnapshots,
    seoChanges,
    actions,
  } = deps;
  const limits = {
    maxRows: config.maxResultRows,
    maxBytes: config.maxResultBytes,
  };
  const tools = createToolRegistry(server, config);

  tools.register(
    "yandex_capabilities",
    {
      title: "Yandex SEO MCP capabilities",
      description: "Show configured services, safety limits and write-tool state.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    () =>
      handleTool(
        async () => ({
          services: {
            metrica: { configured: Boolean(config.metricaToken) },
            webmaster: { configured: Boolean(config.webmasterToken) },
            wordstat: { configured: Boolean(config.wordstat) },
            direct: {
              configured: Boolean(config.directToken),
              sandbox: config.directSandbox ?? false,
              writeRequiresConfirmation: true,
            },
          },
          limits: {
            maxRows: config.maxResultRows,
            maxBytes: config.maxResultBytes,
            timeoutMs: config.httpTimeoutMs,
            maxRetries: config.httpMaxRetries,
            maxConcurrency: config.httpMaxConcurrency ?? 8,
            cacheTtlMs: config.httpCacheTtlMs ?? 30_000,
          },
          monitoring: {
            retentionDays: config.monitorRetentionDays ?? 90,
            intervalMs: config.monitorIntervalMs ?? 0,
            scheduledTargets: config.monitorTargets?.length ?? 0,
          },
          crawler: {
            enabled: config.crawlerEnabled,
            maxPages: config.crawlerMaxPages ?? 200,
            maxDepth: config.crawlerMaxDepth ?? 5,
            concurrency: config.crawlerConcurrency ?? 4,
            maxBodyBytes: config.crawlerMaxBodyBytes ?? 2_000_000,
            snapshotRetentionDays: config.crawlerSnapshotRetentionDays ?? 90,
            snapshotMaxRunsPerTarget: config.crawlerSnapshotMaxRuns ?? 100,
            historyCleanupEnabled: Boolean(
              config.localStateEnabled && config.crawlerHistoryWriteToolsEnabled,
            ),
          },
          registeredTools: tools.counts(),
          queryIntelligence: {
            maxQueries: config.queryMaxQueries ?? 500,
            clusterThreshold: config.queryClusterThreshold ?? 0.42,
            externalAiUsed: false,
          },
          multiUserOAuthConfigured: Boolean(
            config.oauthClientId && config.oauthRedirectUri && config.oauthStorageKey,
          ),
          write: {
            enabled: config.writeEnabled,
            services: config.writeServices,
          },
          localState: config.localStateEnabled,
          transport: config.transport,
        }),
        limits,
      ),
  );

  tools.register(
    "yandex_connection_check",
    {
      title: "Check Yandex API connections",
      description: "Perform minimal authenticated calls to configured Yandex services.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    () =>
      handleTool(async () => {
        const check = async (
          configured: boolean,
          operation: () => Promise<unknown>,
        ): Promise<Record<string, unknown>> => {
          if (!configured) return { configured: false, ok: false };
          try {
            await operation();
            return { configured: true, ok: true };
          } catch (error) {
            return { configured: true, ok: false, error: safeError(error) };
          }
        };
        const [metricaResult, webmasterResult, directResult, wordstatResult] = await Promise.all([
          check(Boolean(config.metricaToken), () =>
            metrica.listCounters({ offset: 1, per_page: 1 }),
          ),
          check(Boolean(config.webmasterToken), () => webmaster.getUser()),
          check(Boolean(config.directToken), () =>
            direct.rpc("campaigns", "get", {
              SelectionCriteria: {},
              FieldNames: ["Id"],
              Page: { Limit: 1 },
            }),
          ),
          check(Boolean(config.wordstat), () => wordstat.request("getRegionsTree", {})),
        ]);
        return {
          metrica: metricaResult,
          webmaster: webmasterResult,
          direct: directResult,
          wordstat: wordstatResult,
          ok: [metricaResult, webmasterResult, directResult, wordstatResult].some(
            (result) => result.ok === true,
          ),
        };
      }, limits),
  );

  registerMetricaTools(tools, metrica, config);
  registerWordstatTools(tools, wordstat, limits);
  registerDirectTools(tools, direct, config);
  registerWebmasterTools(tools, webmaster, config);
  registerSeoTools(tools, metrica, webmaster, config);
  registerMonitoringTools(tools, monitoring, metrica, webmaster, config);
  registerMcpContent(server, metrica, webmaster, monitoring, config, tools);
  registerCrawlerTools(tools, crawler, crawlSnapshots, webmaster, config);
  registerSeoImpactTools(tools, seoChanges, crawlSnapshots, metrica, webmaster, config);
  registerQueryIntelligenceTools(tools, webmaster, crawler, config);
  registerActionTools(tools, actions, config);

  return server;
}

export function createServer(dependencies: ServerDependencies): YandexSeoServer {
  const { config, ...options } = dependencies;
  const deps = createServerDeps(config, options);
  const result: YandexSeoServer = {
    ...deps,
    server: buildMcpServer(config, deps),
  };
  runtimeOptions.set(result, options);
  return result;
}
