import { EventEmitter } from "node:events";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import type {
  ProviderConfig,
  RunEventType,
  SessionConfigOption,
  SessionModeOption,
  SessionModelOption,
} from "@agent-acp/shared";

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: number;
  method: string;
  params?: Record<string, unknown>;
}

type SessionState = {
  sessionId: string;
  currentModeId: string | null;
  currentModelId: string | null;
  availableModes: SessionModeOption[];
  availableModels: SessionModelOption[];
  configOptions: SessionConfigOption[];
};

export interface AcpSessionHandle extends SessionState {
  processId: number;
}

export interface AcpRunHandle {
  runId: string;
  completion: Promise<{ stopReason?: string }>;
}

export interface NormalizedAcpUpdate {
  type: RunEventType;
  sessionId: string | null;
  payload: Record<string, unknown>;
  rawMessage: Record<string, unknown>;
}

type PromptContent = Array<Record<string, unknown>>;

const asObject = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

const asString = (value: unknown): string | null => (typeof value === "string" ? value : null);

const extractText = (value: unknown): string | null => {
  if (typeof value === "string") {
    return value;
  }

  if (Array.isArray(value)) {
    const parts = value
      .map((item) => {
        const record = asObject(item);
        if (record) {
          const content = extractText(record.content);
          if (content) {
            return content;
          }
          const text = asString(record.text);
          if (text) {
            return text;
          }
        }
        return extractText(item) ?? "";
      })
      .filter(Boolean);
    return parts.length > 0 ? parts.join("\n") : null;
  }

  const record = asObject(value);
  if (!record) {
    return null;
  }

  const text = asString(record.text);
  if (text) {
    return text;
  }

  return extractText(record.content);
};

const normalizeModes = (modes: unknown): { currentModeId: string | null; availableModes: SessionModeOption[] } => {
  const record = asObject(modes);
  if (!record) {
    return { currentModeId: null, availableModes: [] };
  }

  const available = Array.isArray(record.availableModes) ? record.availableModes : [];
  return {
    currentModeId: asString(record.currentModeId),
    availableModes: available
      .map((entry) => {
        const value = asObject(entry);
        if (!value) {
          return null;
        }
        const id = asString(value.id);
        const name = asString(value.name);
        if (!id || !name) {
          return null;
        }
        return {
          id,
          name,
          description: asString(value.description),
        };
      })
      .filter((entry): entry is SessionModeOption => entry !== null),
  };
};

const normalizeModels = (models: unknown): { currentModelId: string | null; availableModels: SessionModelOption[] } => {
  const record = asObject(models);
  if (!record) {
    return { currentModelId: null, availableModels: [] };
  }

  const available = Array.isArray(record.availableModels) ? record.availableModels : [];
  return {
    currentModelId: asString(record.currentModelId),
    availableModels: available
      .map((entry) => {
        const value = asObject(entry);
        if (!value) {
          return null;
        }
        const modelId = asString(value.modelId);
        const name = asString(value.name);
        if (!modelId || !name) {
          return null;
        }
        return {
          modelId,
          name,
          description: asString(value.description),
        };
      })
      .filter((entry): entry is SessionModelOption => entry !== null),
  };
};

const normalizeConfigOptions = (configOptions: unknown): SessionConfigOption[] => {
  if (!Array.isArray(configOptions)) {
    return [];
  }

  const normalized: SessionConfigOption[] = [];
  for (const entry of configOptions) {
    const value = asObject(entry);
    if (!value) {
      continue;
    }
    const id = asString(value.id);
    const name = asString(value.name);
    const type = asString(value.type);
    if (!id || !name || !type) {
      continue;
    }

    const options = Array.isArray(value.options)
      ? value.options
          .map((option) => {
            const record = asObject(option);
            if (!record) {
              return null;
            }
            const optionValue = asString(record.value);
            const optionName = asString(record.name);
            if (!optionValue || !optionName) {
              return null;
            }
            return {
              value: optionValue,
              name: optionName,
              description: asString(record.description),
            };
          })
          .filter((option): option is NonNullable<typeof option> => option !== null)
      : [];

    normalized.push({
      id,
      name,
      description: asString(value.description),
      category: asString(value.category),
      type,
      currentValue: value.currentValue ?? null,
      options,
    });
  }

  return normalized;
};

const normalizeSessionState = (sessionId: string, result: unknown): SessionState => {
  const record = asObject(result) ?? {};
  const modes = normalizeModes(record.modes);
  const models = normalizeModels(record.models);
  return {
    sessionId,
    currentModeId: modes.currentModeId,
    currentModelId: models.currentModelId,
    availableModes: modes.availableModes,
    availableModels: models.availableModels,
    configOptions: normalizeConfigOptions(record.configOptions),
  };
};

const normalizeUpdateType = (update: Record<string, unknown>): RunEventType => {
  const sessionUpdate = asString(update.sessionUpdate);
  switch (sessionUpdate) {
    case "agent_message_chunk":
      return "agent_message_chunk";
    case "agent_thought_chunk":
      return "agent_thought_chunk";
    case "user_message_chunk":
      return "user_message_chunk";
    case "tool_call":
      return "tool_call";
    case "tool_call_update":
      return "tool_call_update";
    case "plan":
      return "plan";
    case "usage_update":
      return "usage";
    case "current_mode_update":
      return "mode_update";
    case "session_info_update":
      return "session_info";
    case "config_option_update":
      return "config_option_update";
    case "available_commands_update":
      return "available_commands";
    default:
      break;
  }

  if ("toolCallId" in update) {
    return "tool_call_update";
  }
  if ("entries" in update) {
    return "plan";
  }
  if ("currentModeId" in update) {
    return "mode_update";
  }
  if ("configOption" in update || "configOptions" in update) {
    return "config_option_update";
  }
  if ("availableCommands" in update) {
    return "available_commands";
  }
  if ("title" in update && "cwd" in update) {
    return "session_info";
  }
  if ("content" in update || "text" in update) {
    return "agent_message_chunk";
  }
  return "info";
};

const normalizeUpdatePayload = (updateType: RunEventType, update: Record<string, unknown>): Record<string, unknown> => {
  const text = extractText(update.content ?? update.text);
  const payload: Record<string, unknown> = {
    updateType,
    ...update,
  };

  if (text) {
    payload.text = text;
  }

  if (updateType === "mode_update") {
    payload.currentModeId = asString(update.currentModeId);
  }

  if (updateType === "tool_call" || updateType === "tool_call_update") {
    payload.title = asString(update.title);
    payload.status = asString(update.status);
    payload.toolCallId = asString(update.toolCallId);
  }

  return payload;
};

export class AcpClient extends EventEmitter {
  private process: ChildProcessWithoutNullStreams | undefined;
  private readonly pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  private nextId = 1;
  private buffer = "";
  private started = false;

  constructor(
    private readonly providerConfig: ProviderConfig,
    private readonly cwd: string,
    private readonly forwardedEnv: Record<string, string | undefined>,
  ) {
    super();
  }

  async start(): Promise<void> {
    if (this.started) {
      return;
    }

    this.process = spawn(this.providerConfig.command, this.providerConfig.args, {
      cwd: this.cwd,
      env: {
        ...process.env,
        ...this.forwardedEnv,
        ...this.providerConfig.env,
      },
      stdio: "pipe",
      shell: false,
    });

    this.process.stdout.setEncoding("utf8");
    this.process.stdout.on("data", (chunk: string) => this.handleStdout(chunk));
    this.process.stderr.setEncoding("utf8");
    this.process.stderr.on("data", (chunk: string) => this.emit("stderr", chunk));
    this.process.on("error", (error) => this.emit("error", error));
    this.process.on("exit", (code, signal) => this.emit("exit", { code, signal }));

    await this.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
      clientInfo: {
        name: "agent-acp-manager",
        title: "AgentACP Manager",
        version: "0.2.0",
      },
    });

    this.started = true;
  }

  async startSession(): Promise<AcpSessionHandle> {
    await this.start();
    const result = await this.request("session/new", {
      cwd: this.cwd,
      mcpServers: [],
    });
    const record = asObject(result);
    const sessionId = asString(record?.sessionId);
    if (!sessionId) {
      throw new Error("ACP adapter did not return a sessionId");
    }
    return {
      processId: this.process?.pid ?? -1,
      ...normalizeSessionState(sessionId, record),
    };
  }

  async loadSession(sessionId: string): Promise<AcpSessionHandle> {
    await this.start();
    const result = await this.request("session/load", {
      sessionId,
      cwd: this.cwd,
      mcpServers: [],
    });
    return {
      processId: this.process?.pid ?? -1,
      ...normalizeSessionState(sessionId, result),
    };
  }

  async sendPrompt(input: {
    runId: string;
    sessionId: string;
    prompt: PromptContent;
  }): Promise<AcpRunHandle> {
    const completion = this.request("session/prompt", {
      sessionId: input.sessionId,
      prompt: input.prompt,
    }).then((result) => result as { stopReason?: string });

    return {
      runId: input.runId,
      completion,
    };
  }

  async cancelRun(sessionId: string): Promise<void> {
    try {
      await this.request("session/cancel", { sessionId });
    } catch {
      this.dispose();
    }
  }

  async setSessionMode(sessionId: string, modeId: string): Promise<void> {
    await this.request("session/set_mode", { sessionId, modeId });
  }

  async setSessionModel(sessionId: string, modelId: string): Promise<void> {
    await this.request("session/set_model", { sessionId, modelId });
  }

  async setSessionConfigOption(sessionId: string, configId: string, value: unknown): Promise<void> {
    await this.request("session/set_config_option", { sessionId, configId, value });
  }

  dispose(): void {
    this.process?.kill();
    this.process = undefined;
    this.started = false;
  }

  private handleStdout(chunk: string): void {
    this.buffer += chunk;
    const lines = this.buffer.split(/\r?\n/g);
    this.buffer = lines.pop() ?? "";

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) {
        continue;
      }

      const message = JSON.parse(trimmed) as JsonRpcResponse | JsonRpcRequest;

      if ("id" in message && message.id !== undefined && !("method" in message)) {
        const pending = this.pending.get(message.id);
        if (!pending) {
          continue;
        }

        this.pending.delete(message.id);
        if (message.error) {
          pending.reject(new Error(message.error.message));
        } else {
          pending.resolve(message.result);
        }
        continue;
      }

      if ("method" in message && message.id !== undefined) {
        this.handleServerRequest(message as JsonRpcRequest & { id: number });
        continue;
      }

      if ("method" in message) {
        this.handleNotification(message as JsonRpcRequest);
      }
    }
  }

  private handleNotification(message: JsonRpcRequest): void {
    const params = asObject(message.params) ?? {};
    if (message.method === "session/update") {
      const update = asObject(params.update) ?? {};
      const sessionId = asString(params.sessionId);
      const updateType = normalizeUpdateType(update);
      const payload = normalizeUpdatePayload(updateType, update);
      const normalized: NormalizedAcpUpdate = {
        type: updateType,
        sessionId,
        payload,
        rawMessage: {
          method: message.method,
          params,
        },
      };
      this.emit("notification", normalized);
      return;
    }

    this.emit("notification", {
      type: "info" as const,
      sessionId: asString(params.sessionId),
      payload: {
        method: message.method,
        ...params,
      },
      rawMessage: {
        method: message.method,
        params,
      },
    } satisfies NormalizedAcpUpdate);
  }

  private handleServerRequest(message: JsonRpcRequest & { id: number }): void {
    if (message.method === "session/request_permission") {
      this.emit("permission_request", message.params ?? {});
      this.sendRaw({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          outcome: "allow_once",
        },
      });
      return;
    }

    this.sendRaw({
      jsonrpc: "2.0",
      id: message.id,
      result: {},
    });
  }

  private async request(method: string, params?: Record<string, unknown>): Promise<unknown> {
    const id = this.nextId;
    this.nextId += 1;

    const promise = new Promise<unknown>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.sendRaw({
        jsonrpc: "2.0",
        id,
        method,
        params,
      });
    });

    return promise;
  }

  private sendRaw(payload: Record<string, unknown>): void {
    if (!this.process?.stdin.writable) {
      throw new Error("ACP process stdin is not writable");
    }

    this.process.stdin.write(`${JSON.stringify(payload)}\n`);
  }
}
