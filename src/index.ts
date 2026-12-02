#!/usr/bin/env node

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ZodError } from "zod";
import { loadConfig } from "./config.js";
import { buildMcpServer, createServerDeps } from "./server.js";
import { startMonitoringScheduler } from "./monitoring/tools.js";
import { startHttpTransport } from "./transports/http.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const dependencies = createServerDeps(config);
  const stopMonitoring = startMonitoringScheduler(
    config.monitorTargets ?? [],
    config.monitorIntervalMs ?? 0,
    dependencies.monitoring,
    dependencies.metrica,
    dependencies.webmaster,
  );
  let closeTransport: () => Promise<void>;
  let openedServer: ReturnType<typeof buildMcpServer> | undefined;

  const shutdown = async (): Promise<void> => {
    stopMonitoring?.();
    await closeTransport();
    await openedServer?.close();
    process.exitCode = 0;
  };

  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());

  if (config.transport === "http") {
    const httpServer = await startHttpTransport(dependencies, config);
    closeTransport = () =>
      new Promise<void>((resolve, reject) => {
        httpServer.close((error) => (error ? reject(error) : resolve()));
      });
    process.stderr.write(
      `Yandex SEO MCP listening on http://${config.httpHost}:${config.httpPort}/mcp\n`,
    );
  } else {
    openedServer = buildMcpServer(config, dependencies);
    const transport = new StdioServerTransport();
    closeTransport = async () => transport.close();
    await openedServer.connect(transport);
  }
}

main().catch((error: unknown) => {
  const message =
    error instanceof ZodError
      ? `Invalid configuration: ${error.issues.map((issue) => issue.message).join("; ")}`
      : error instanceof Error
        ? error.message
        : String(error);
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
});
