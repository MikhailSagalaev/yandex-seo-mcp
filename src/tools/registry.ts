import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { serviceWritesAllowed, type AppConfig } from "../config.js";
import { classifyTool, type ToolClass } from "./classification.js";

export interface RegisteredToolCounts {
  read: number;
  "write-direct": number;
  "write-metrica": number;
  "write-webmaster": number;
  "local-state": number;
  crawler: number;
}

export interface ToolRegistry {
  register: McpServer["registerTool"];
  server: McpServer;
  attemptedNames(): readonly string[];
  registeredNames(): readonly string[];
  counts(): RegisteredToolCounts;
}

export function emptyToolCounts(): RegisteredToolCounts {
  return {
    read: 0,
    "write-direct": 0,
    "write-metrica": 0,
    "write-webmaster": 0,
    "local-state": 0,
    crawler: 0,
  };
}

export function isToolClassEnabled(toolClass: ToolClass, config: AppConfig): boolean {
  switch (toolClass) {
    case "read":
      return true;
    case "write-direct":
      return serviceWritesAllowed(config, "direct");
    case "write-metrica":
      return serviceWritesAllowed(config, "metrica");
    case "write-webmaster":
      return serviceWritesAllowed(config, "webmaster");
    case "local-state":
      return config.localStateEnabled;
    case "crawler":
      return config.crawlerEnabled;
    default: {
      const exhaustive: never = toolClass;
      throw new Error(`Unknown tool class ${String(exhaustive)}`);
    }
  }
}

export function createToolRegistry(server: McpServer, config: AppConfig): ToolRegistry {
  const attempted: string[] = [];
  const registered: string[] = [];
  const counts = emptyToolCounts();

  const register = ((
    name: string,
    toolConfig: Parameters<McpServer["registerTool"]>[1],
    handler: Parameters<McpServer["registerTool"]>[2],
  ) => {
    attempted.push(name);
    const toolClass = classifyTool(name);
    if (!isToolClassEnabled(toolClass, config)) return undefined;
    registered.push(name);
    counts[toolClass] += 1;
    return server.registerTool(name, toolConfig, handler);
  }) as McpServer["registerTool"];

  return {
    register,
    server,
    attemptedNames: () => [...attempted],
    registeredNames: () => [...registered],
    counts: () => ({ ...counts }),
  };
}
