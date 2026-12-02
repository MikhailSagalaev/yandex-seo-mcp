import { serve, type HttpBindings, type ServerType } from "@hono/node-server";
import { RESPONSE_ALREADY_SENT } from "@hono/node-server/utils/response";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  StreamableHTTPServerTransport,
  type StreamableHTTPServerTransportOptions,
} from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { Hono } from "hono";
import type { ServerResponse } from "node:http";
import { YandexOAuthManager } from "../auth/oauth.js";
import type { AppConfig } from "../config.js";
import { buildMcpServer, createProfileDeps, type ServerDeps } from "../server.js";
import { telemetry } from "../shared/telemetry.js";

export interface HttpTransportOptions {
  createMcpServer?: typeof buildMcpServer;
}

const openMcpServers = new Set<McpServer>();

export function getOpenMcpServerCount(): number {
  return openMcpServers.size;
}

export function createOAuthProfileConfig(config: AppConfig, accessToken: string): AppConfig {
  const profileConfig = { ...config };
  // An agency login belongs to the operator, not to arbitrary OAuth users.
  delete profileConfig.directClientLogin;
  delete profileConfig.wordstat;
  return {
    ...profileConfig,
    metricaToken: accessToken,
    webmasterToken: accessToken,
    directToken: accessToken,
  };
}

function jsonRpcError(code: number, message: string) {
  return {
    jsonrpc: "2.0" as const,
    error: { code, message },
    id: null,
  };
}

function trackRequest(
  mcpServer: McpServer,
  transport: StreamableHTTPServerTransport,
  outgoing: ServerResponse,
  owned: Set<McpServer>,
): void {
  openMcpServers.add(mcpServer);
  owned.add(mcpServer);
  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    openMcpServers.delete(mcpServer);
    owned.delete(mcpServer);
    void transport.close().catch(() => undefined);
    void mcpServer.close().catch(() => undefined);
  };
  outgoing.on("close", release);
}

export async function startHttpTransport(
  dependencies: ServerDeps,
  config: AppConfig,
  options: HttpTransportOptions = {},
): Promise<ServerType> {
  const oauthConfigured = Boolean(
    config.oauthClientId && config.oauthRedirectUri && config.oauthStorageKey,
  );
  if (
    config.httpHost !== "127.0.0.1" &&
    config.httpHost !== "localhost" &&
    config.httpHost !== "::1" &&
    !config.mcpBearerToken &&
    !oauthConfigured
  ) {
    throw new Error(
      "MCP_HTTP_BEARER_TOKEN or Yandex OAuth PKCE is required when HTTP binds to a non-loopback host",
    );
  }

  const app = new Hono<{ Bindings: HttpBindings }>();
  const oauth = oauthConfigured ? new YandexOAuthManager(config) : undefined;
  const rateWindows = new Map<string, { startedAt: number; count: number }>();
  const ownedServers = new Set<McpServer>();
  const createMcpServer = options.createMcpServer ?? buildMcpServer;

  if (oauth) {
    app.get("/oauth/start", (context) => {
      const profile = context.req.query("profile");
      if (!profile || !/^[a-zA-Z0-9_.@-]{1,100}$/.test(profile))
        return context.json({ error: "A valid profile query parameter is required" }, 400);
      return context.json(oauth.createAuthorization(profile));
    });

    app.get("/oauth/callback", async (context) => {
      const state = context.req.query("state");
      const code = context.req.query("code");
      if (!state || !code) return context.json({ error: "state and code are required" }, 400);
      try {
        const result = await oauth.exchangeCallback(state, code);
        return context.json({
          status: "authorized",
          profile: result.profile,
          mcpBearerToken: result.sessionToken,
          warning: "Store this MCP bearer token securely; it is shown only once.",
        });
      } catch (error) {
        return context.json(
          { error: error instanceof Error ? error.message : "OAuth callback failed" },
          400,
        );
      }
    });
  }

  app.all("/mcp", async (context) => {
    const outgoing = context.env.outgoing;
    try {
      const remoteAddress = context.env.incoming.socket.remoteAddress ?? "unknown";
      const now = Date.now();
      const window = rateWindows.get(remoteAddress);
      const limit = config.httpRateLimitPerMinute ?? 120;
      if (!window || now - window.startedAt >= 60_000) {
        rateWindows.set(remoteAddress, { startedAt: now, count: 1 });
      } else {
        window.count += 1;
        if (window.count > limit)
          return context.json({ error: "rate_limit_exceeded" }, 429, {
            "Retry-After": "60",
          });
      }

      if (context.req.method !== "POST") {
        return context.json(jsonRpcError(-32_000, "Method not allowed"), 405, {
          Allow: "POST",
        });
      }

      const authorization = context.req.header("authorization");
      const bearer = authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
      let requestConfig = config;
      let requestDeps = dependencies;
      if (config.mcpBearerToken || oauth) {
        if (bearer && config.mcpBearerToken && bearer === config.mcpBearerToken) {
          requestConfig = config;
          requestDeps = dependencies;
        } else if (bearer && oauth) {
          const profile = await oauth.resolveSessionToken(bearer);
          if (!profile) {
            return context.json({ error: "invalid_token" }, 401, {
              "WWW-Authenticate": 'Bearer error="invalid_token"',
            });
          }
          requestConfig = createOAuthProfileConfig(config, profile.accessToken);
          requestDeps = createProfileDeps(dependencies, requestConfig);
        } else {
          return context.json({ error: "authentication_required" }, 401, {
            "WWW-Authenticate": "Bearer",
          });
        }
      }

      const mcpServer = createMcpServer(requestConfig, requestDeps);
      // Explicit undefined selects stateless mode. The SDK types omit `| undefined`, which
      // exactOptionalPropertyTypes rejects, so the assertion stays at the type level.
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
      } as unknown as StreamableHTTPServerTransportOptions);
      trackRequest(mcpServer, transport, outgoing, ownedServers);
      await mcpServer.connect(transport);
      const parsedBody = await context.req.json().catch(() => undefined);
      await transport.handleRequest(context.env.incoming, outgoing, parsedBody);
      // The transport already wrote the Node response. Returning a body here makes Hono write it again.
      return RESPONSE_ALREADY_SENT;
    } catch {
      if (!outgoing.headersSent) {
        return context.json(jsonRpcError(-32_603, "Internal server error"), 500);
      }
      return RESPONSE_ALREADY_SENT;
    }
  });

  app.get("/health", (context) => context.json({ status: "ok", transport: "streamable-http" }));
  app.get("/ready", (context) =>
    context.json({
      status:
        config.metricaToken || config.webmasterToken || config.wordstat || oauthConfigured
          ? "ready"
          : "degraded",
      services: {
        metrica: Boolean(config.metricaToken),
        webmaster: Boolean(config.webmasterToken),
        wordstat: Boolean(config.wordstat),
        multiUserOAuth: oauthConfigured,
      },
    }),
  );
  app.get("/metrics", (context) => context.json(telemetry.snapshot()));

  const httpServer = await new Promise<ServerType>((resolve, reject) => {
    const server = serve(
      {
        fetch: app.fetch,
        hostname: config.httpHost,
        port: config.httpPort,
      },
      () => {
        server.off("error", reject);
        resolve(server);
      },
    );
    server.once("error", reject);
  });
  httpServer.once("close", () => {
    for (const mcpServer of [...ownedServers]) {
      ownedServers.delete(mcpServer);
      openMcpServers.delete(mcpServer);
      void mcpServer.close().catch(() => undefined);
    }
  });
  return httpServer;
}
