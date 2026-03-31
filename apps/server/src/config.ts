import path from "node:path";
import process from "node:process";
import { providerConfigSchema, type ProviderConfig, type ProviderStatus } from "@agent-acp/shared";

const splitArgs = (value: string | undefined, fallback: string[]): string[] => {
  if (!value || value.trim().length === 0) {
    return fallback;
  }

  const trimmed = value.trim();

  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed) && parsed.every((item) => typeof item === "string")) {
        return parsed;
      }
    } catch {
      return fallback;
    }
  }

  return trimmed.split(/\s+/g);
};

const parseProviderConfigs = (): ProviderConfig[] => {
  const raw = process.env.ACP_PROVIDER_CONFIGS_JSON;
  if (raw) {
    return providerConfigSchema.array().parse(JSON.parse(raw) as unknown);
  }

  return [
    providerConfigSchema.parse({
      id: "codex",
      type: "codex",
      command: process.env.CODEX_ACP_COMMAND ?? "npx",
      args: splitArgs(process.env.CODEX_ACP_ARGS, ["@zed-industries/codex-acp"]),
      env: {},
      cwdStrategy: "project-root",
    }),
    providerConfigSchema.parse({
      id: "claude",
      type: "claude",
      command: process.env.CLAUDE_ACP_COMMAND ?? "npx",
      args: splitArgs(process.env.CLAUDE_ACP_ARGS, ["@zed-industries/claude-agent-acp"]),
      env: {},
      cwdStrategy: "project-root",
    }),
  ];
};

const buildProviderStatuses = (providerConfigs: ProviderConfig[]): ProviderStatus[] =>
  providerConfigs.map((providerConfig) => {
    if (providerConfig.type === "codex") {
      const available = Boolean(process.env.OPENAI_API_KEY || process.env.CODEX_API_KEY);
      return {
        id: providerConfig.id,
        type: providerConfig.type,
        available,
        command: providerConfig.command,
        args: providerConfig.args,
        reason: available ? null : "Missing OPENAI_API_KEY or CODEX_API_KEY",
      };
    }

    const available = Boolean(process.env.ANTHROPIC_API_KEY);
    return {
      id: providerConfig.id,
      type: providerConfig.type,
      available,
      command: providerConfig.command,
      args: providerConfig.args,
      reason: available ? null : "Missing ANTHROPIC_API_KEY",
    };
  });

export interface AppConfig {
  host: string;
  port: number;
  dataDir: string;
  databasePath: string;
  publicDir: string;
  workspaceRoot: string;
  providerConfigs: ProviderConfig[];
  providerStatuses: ProviderStatus[];
  openAiModel: string;
  plannerEnabled: boolean;
  plannerApiKey: string | undefined;
}

export const loadConfig = (): AppConfig => {
  const workspaceRoot = process.env.WORKSPACE_ROOT ?? path.resolve(process.cwd(), "data", "workspaces");
  const dataDir = process.env.DATA_DIR ?? path.resolve(process.cwd(), "data");
  const providerConfigs = parseProviderConfigs();

  return {
    host: process.env.HOST ?? "0.0.0.0",
    port: Number.parseInt(process.env.PORT ?? "3000", 10),
    dataDir,
    databasePath: process.env.DATABASE_PATH ?? path.resolve(dataDir, "agent-acp.sqlite"),
    publicDir: path.resolve(process.cwd(), "..", "web", "dist"),
    workspaceRoot,
    providerConfigs,
    providerStatuses: buildProviderStatuses(providerConfigs),
    openAiModel: process.env.OPENAI_MODEL ?? "gpt-4.1",
    plannerEnabled: Boolean(process.env.OPENAI_API_KEY),
    plannerApiKey: process.env.OPENAI_API_KEY,
  };
};
