import type {
  AppEvent,
  Project,
  ProviderConfig,
  ProviderStatus,
  Run,
  RunMode,
  TaskNode,
  TaskNodeSession,
} from "@agent-acp/shared";
import { AppDatabase } from "./db.js";
import { ProjectEventBus } from "./event-bus.js";
import { AcpClient, type NormalizedAcpUpdate } from "./acp-client.js";

interface ActiveNodeSession {
  client: AcpClient;
  session: TaskNodeSession;
}

interface ActiveRun {
  client: AcpClient;
  sessionId: string;
  sessionKey: string;
  projectId: string;
  taskNodeId: string;
  provider: TaskNode["provider"];
}

const now = (): string => new Date().toISOString();

const createTaskPrompt = (mode: RunMode, taskTitle: string, taskDescription: string, approvedPlan?: string): string => {
  if (mode === "plan") {
    return [
      "你处于 PLAN 回合。",
      "不要修改文件，不要运行命令，不要请求执行权限。",
      "请输出实现计划、接口影响、风险、测试点，以及建议的执行顺序。",
      `任务标题：${taskTitle}`,
      `任务说明：${taskDescription}`,
    ].join("\n");
  }

  return [
    "你处于 EXECUTE 回合。",
    "请根据已批准的计划执行任务，并在结束时给出结果总结、测试结果和后续建议。",
    approvedPlan ? `已批准计划：\n${approvedPlan}` : "无额外计划约束。",
    `任务标题：${taskTitle}`,
    `任务说明：${taskDescription}`,
  ].join("\n");
};

const createPromptBlocks = (
  runMode: RunMode,
  node: TaskNode,
  options?: { approvedPlan?: string; message?: string },
): Array<Record<string, unknown>> => {
  if (runMode === "chat") {
    return [
      {
        type: "text",
        text: options?.message ?? "",
      },
    ];
  }

  return [
    {
      type: "text",
      text: createTaskPrompt(runMode, node.title, node.description, options?.approvedPlan),
    },
  ];
};

const sessionKeyOf = (taskNodeId: string, provider: TaskNode["provider"]): string => `${taskNodeId}:${provider}`;

export class RunOrchestrator {
  private readonly activeRuns = new Map<string, ActiveRun>();
  private readonly activeSessions = new Map<string, ActiveNodeSession>();

  constructor(
    private readonly database: AppDatabase,
    private readonly eventBus: ProjectEventBus,
    private readonly providerConfigs: ProviderConfig[],
    private readonly providerStatuses: ProviderStatus[],
  ) {}

  getProviderStatuses(): ProviderStatus[] {
    return this.providerStatuses;
  }

  async close(): Promise<void> {
    for (const { client } of this.activeSessions.values()) {
      client.dispose();
    }
    this.activeSessions.clear();
    this.activeRuns.clear();
  }

  runNode(project: Project, node: TaskNode, mode: Exclude<RunMode, "chat">): Run {
    const existingSession = this.database.getTaskNodeSession(node.id, node.provider);
    const run = this.database.createRun({
      projectId: project.id,
      taskNodeId: node.id,
      mode,
      provider: node.provider,
      sessionId: existingSession?.sessionId ?? null,
    });

    this.publish(project.id, {
      type: "run.created",
      projectId: project.id,
      payload: run,
    });

    queueMicrotask(() => {
      void this.executePrompt(project, node, run, {
        mode,
        provider: node.provider,
        approvedPlan: node.planText ?? undefined,
      });
    });

    return run;
  }

  chatNode(
    project: Project,
    node: TaskNode,
    input: {
      provider?: TaskNode["provider"];
      message: string;
      mode?: string;
    },
  ): Run {
    const provider = input.provider ?? node.provider;
    const existingSession = this.database.getTaskNodeSession(node.id, provider);
    const run = this.database.createRun({
      projectId: project.id,
      taskNodeId: node.id,
      mode: "chat",
      provider,
      sessionId: existingSession?.sessionId ?? null,
    });

    this.publish(project.id, {
      type: "run.created",
      projectId: project.id,
      payload: run,
    });

    queueMicrotask(() => {
      const promptInput: {
        mode: RunMode;
        provider: TaskNode["provider"];
        message: string;
        requestedMode?: string;
      } = {
        mode: "chat",
        provider,
        message: input.message,
      };
      if (input.mode) {
        promptInput.requestedMode = input.mode;
      }
      void this.executePrompt(project, node, run, promptInput);
    });

    return run;
  }

  async cancelRun(runId: string): Promise<Run> {
    const active = this.activeRuns.get(runId);
    if (!active) {
      return this.database.updateRun(runId, {
        status: "cancelled",
        endedAt: now(),
      });
    }

    await active.client.cancelRun(active.sessionId);
    const run = this.database.updateRun(runId, {
      status: "cancelled",
      endedAt: now(),
    });
    this.publish(active.projectId, {
      type: "run.updated",
      projectId: active.projectId,
      payload: run,
    });

    const existingSession = this.database.getTaskNodeSession(active.taskNodeId, active.provider);
    const session = this.database.upsertTaskNodeSession({
      projectId: active.projectId,
      taskNodeId: active.taskNodeId,
      provider: active.provider,
      sessionId: active.sessionId,
      cwd: existingSession?.cwd ?? this.activeSessions.get(active.sessionKey)?.session.cwd ?? "",
      status: "idle",
      currentModeId: existingSession?.currentModeId ?? null,
      currentModelId: existingSession?.currentModelId ?? null,
      availableModes: existingSession?.availableModes ?? [],
      availableModels: existingSession?.availableModels ?? [],
      configOptions: existingSession?.configOptions ?? [],
      lastError: null,
    });
    this.publish(active.projectId, {
      type: "session.updated",
      projectId: active.projectId,
      payload: session,
    });

    return run;
  }

  async getOrCreateSession(project: Project, node: TaskNode, provider: TaskNode["provider"]): Promise<TaskNodeSession> {
    const active = await this.ensureSession(project, node, provider);
    return active.session;
  }

  async setSessionMode(project: Project, node: TaskNode, provider: TaskNode["provider"], modeId: string): Promise<TaskNodeSession> {
    const active = await this.ensureSession(project, node, provider);
    await active.client.setSessionMode(active.session.sessionId, modeId);
    const session = this.database.upsertTaskNodeSession({
      projectId: project.id,
      taskNodeId: node.id,
      provider,
      sessionId: active.session.sessionId,
      cwd: active.session.cwd,
      status: active.session.status,
      currentModeId: modeId,
      currentModelId: active.session.currentModelId,
      availableModes: active.session.availableModes,
      availableModels: active.session.availableModels,
      configOptions: active.session.configOptions,
      lastError: null,
    });
    this.activeSessions.set(sessionKeyOf(node.id, provider), {
      client: active.client,
      session,
    });
    this.publish(project.id, { type: "session.updated", projectId: project.id, payload: session });
    return session;
  }

  async setSessionModel(project: Project, node: TaskNode, provider: TaskNode["provider"], modelId: string): Promise<TaskNodeSession> {
    const active = await this.ensureSession(project, node, provider);
    await active.client.setSessionModel(active.session.sessionId, modelId);
    const session = this.database.upsertTaskNodeSession({
      projectId: project.id,
      taskNodeId: node.id,
      provider,
      sessionId: active.session.sessionId,
      cwd: active.session.cwd,
      status: active.session.status,
      currentModeId: active.session.currentModeId,
      currentModelId: modelId,
      availableModes: active.session.availableModes,
      availableModels: active.session.availableModels,
      configOptions: active.session.configOptions,
      lastError: null,
    });
    this.activeSessions.set(sessionKeyOf(node.id, provider), {
      client: active.client,
      session,
    });
    this.publish(project.id, { type: "session.updated", projectId: project.id, payload: session });
    return session;
  }

  private async executePrompt(
    project: Project,
    node: TaskNode,
    run: Run,
    input: {
      mode: RunMode;
      provider: TaskNode["provider"];
      approvedPlan?: string;
      message?: string;
      requestedMode?: string;
    },
  ): Promise<void> {
    const providerStatus = this.providerStatuses.find((status) => status.type === input.provider);
    if (providerStatus && !providerStatus.available) {
      await this.failRun(project.id, node.id, run.id, input.mode, providerStatus.reason ?? "Provider unavailable");
      return;
    }

    let activeSession: ActiveNodeSession | undefined;
    const transcript: string[] = [];

    const updateSession = (patch: Partial<TaskNodeSession>): TaskNodeSession => {
      const current = activeSession?.session ?? this.database.getTaskNodeSession(node.id, input.provider);
      if (!current) {
        throw new Error("Session state is missing");
      }
      const session = this.database.upsertTaskNodeSession({
        projectId: project.id,
        taskNodeId: node.id,
        provider: input.provider,
        sessionId: patch.sessionId ?? current.sessionId,
        cwd: patch.cwd ?? current.cwd,
        status: patch.status ?? current.status,
        currentModeId: patch.currentModeId ?? current.currentModeId,
        currentModelId: patch.currentModelId ?? current.currentModelId,
        availableModes: patch.availableModes ?? current.availableModes,
        availableModels: patch.availableModels ?? current.availableModels,
        configOptions: patch.configOptions ?? current.configOptions,
        lastError: patch.lastError === undefined ? current.lastError : patch.lastError,
      });
      activeSession = activeSession ? { client: activeSession.client, session } : activeSession;
      if (activeSession) {
        this.activeSessions.set(sessionKeyOf(node.id, input.provider), activeSession);
      }
      this.publish(project.id, { type: "session.updated", projectId: project.id, payload: session });
      return session;
    };

    try {
      activeSession = await this.ensureSession(project, node, input.provider);
      if (this.isSessionBusy(sessionKeyOf(node.id, input.provider))) {
        throw new Error("This task session is already processing another prompt");
      }

      if (input.requestedMode) {
        await activeSession.client.setSessionMode(activeSession.session.sessionId, input.requestedMode);
        updateSession({ currentModeId: input.requestedMode });
      }

      const handleStderr = (chunk: string) => {
        const event = this.database.addRunEvent({
          runId: run.id,
          projectId: project.id,
          taskNodeId: node.id,
          sessionId: activeSession?.session.sessionId ?? null,
          type: "info",
          payload: { stream: "stderr", chunk },
        });
        this.publish(project.id, { type: "run.event", projectId: project.id, payload: event });
      };

      const handleNotification = (message: NormalizedAcpUpdate) => {
        if (message.sessionId && message.sessionId !== activeSession?.session.sessionId) {
          return;
        }

        const text = typeof message.payload.text === "string" ? message.payload.text : "";
        if (message.type === "agent_message_chunk" && text) {
          transcript.push(text);
        }

        if (message.type === "mode_update") {
          updateSession({ currentModeId: typeof message.payload.currentModeId === "string" ? message.payload.currentModeId : null });
        }

        if (message.type === "config_option_update" && Array.isArray(message.payload.configOptions)) {
          updateSession({ configOptions: message.payload.configOptions as TaskNodeSession["configOptions"] });
        }

        if (message.type === "session_info") {
          updateSession({
            currentModeId:
              typeof message.payload.currentModeId === "string"
                ? message.payload.currentModeId
                : activeSession?.session.currentModeId ?? null,
            currentModelId:
              typeof message.payload.currentModelId === "string"
                ? message.payload.currentModelId
                : activeSession?.session.currentModelId ?? null,
          });
        }

        const event = this.database.addRunEvent({
          runId: run.id,
          projectId: project.id,
          taskNodeId: node.id,
          sessionId: activeSession?.session.sessionId ?? null,
          type: message.type,
          payload: message.payload,
        });
        this.publish(project.id, { type: "run.event", projectId: project.id, payload: event });
      };

      const handlePermissionRequest = (params: Record<string, unknown>) => {
        const event = this.database.addRunEvent({
          runId: run.id,
          projectId: project.id,
          taskNodeId: node.id,
          sessionId: activeSession?.session.sessionId ?? null,
          type: "permission_request",
          payload: params,
        });
        this.publish(project.id, { type: "run.event", projectId: project.id, payload: event });
      };

      activeSession.client.on("stderr", handleStderr);
      activeSession.client.on("notification", handleNotification);
      activeSession.client.on("permission_request", handlePermissionRequest);

      this.activeRuns.set(run.id, {
        client: activeSession.client,
        sessionId: activeSession.session.sessionId,
        sessionKey: sessionKeyOf(node.id, input.provider),
        projectId: project.id,
        taskNodeId: node.id,
        provider: input.provider,
      });

      updateSession({ status: "running", lastError: null });
      this.database.updateRun(run.id, {
        sessionId: activeSession.session.sessionId,
        status: "running",
        startedAt: now(),
      });

      if (input.mode !== "chat") {
        this.database.updateTaskNode(node.id, { status: "running" });
        this.publish(project.id, {
          type: "task.updated",
          projectId: project.id,
          payload: this.database.getTaskNode(node.id),
        });
      }

      this.publish(project.id, {
        type: "run.updated",
        projectId: project.id,
        payload: this.database.getRun(run.id),
      });

      const handle = await activeSession.client.sendPrompt({
        runId: run.id,
        sessionId: activeSession.session.sessionId,
        prompt: createPromptBlocks(
          input.mode,
          node,
          {
            ...(input.approvedPlan ? { approvedPlan: input.approvedPlan } : {}),
            ...(input.message ? { message: input.message } : {}),
          },
        ),
      });
      const result = await handle.completion;
      const latestRun = this.database.getRun(run.id);
      if (latestRun.status === "cancelled") {
        updateSession({ status: "idle", lastError: null });
        return;
      }
      const combinedOutput = transcript.filter(Boolean).join("\n").trim() || `ACP stopReason: ${result.stopReason ?? "unknown"}`;
      const completedRun = this.database.updateRun(run.id, { status: "completed", endedAt: now() });

      if (input.mode === "plan") {
        this.database.updateTaskNode(node.id, { status: "planned", planText: combinedOutput });
      } else if (input.mode === "execute") {
        this.database.updateTaskNode(node.id, { status: "completed", resultSummary: combinedOutput });
      }

      updateSession({ status: "idle", lastError: null });

      const completionEvent = this.database.addRunEvent({
        runId: run.id,
        projectId: project.id,
        taskNodeId: node.id,
        sessionId: activeSession.session.sessionId,
        type: "complete",
        payload: { stopReason: result.stopReason ?? "end_turn", output: combinedOutput },
      });

      this.publish(project.id, {
        type: "task.updated",
        projectId: project.id,
        payload: this.database.getTaskNode(node.id),
      });
      this.publish(project.id, { type: "run.updated", projectId: project.id, payload: completedRun });
      this.publish(project.id, { type: "run.event", projectId: project.id, payload: completionEvent });

      activeSession.client.off("stderr", handleStderr);
      activeSession.client.off("notification", handleNotification);
      activeSession.client.off("permission_request", handlePermissionRequest);
    } catch (error) {
      if (activeSession) {
        updateSession({ status: "error", lastError: error instanceof Error ? error.message : String(error) });
      }
      await this.failRun(project.id, node.id, run.id, input.mode, error);
    } finally {
      this.activeRuns.delete(run.id);
    }
  }

  private async ensureSession(project: Project, node: TaskNode, provider: TaskNode["provider"]): Promise<ActiveNodeSession> {
    const key = sessionKeyOf(node.id, provider);
    const current = this.activeSessions.get(key);
    if (current) {
      return current;
    }

    const providerConfig = this.providerConfigs.find((item) => item.type === provider);
    if (!providerConfig) {
      throw new Error(`Provider ${provider} is not configured`);
    }

    const cwd =
      providerConfig.cwdStrategy === "custom-path" && providerConfig.customCwd
        ? providerConfig.customCwd
        : project.gitRepoPath ?? project.targetPath;

    const existingSession = this.database.getTaskNodeSession(node.id, provider);
    const client = new AcpClient(providerConfig, cwd, {
      OPENAI_API_KEY: process.env.OPENAI_API_KEY,
      CODEX_API_KEY: process.env.CODEX_API_KEY,
      ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
    });

    client.on("exit", () => {
      this.activeSessions.delete(key);
    });
    client.on("error", () => {
      this.activeSessions.delete(key);
    });

    let sessionHandle;
    if (existingSession?.sessionId) {
      try {
        sessionHandle = await client.loadSession(existingSession.sessionId);
      } catch {
        sessionHandle = await client.startSession();
      }
    } else {
      sessionHandle = await client.startSession();
    }

    const session = this.database.upsertTaskNodeSession({
      projectId: project.id,
      taskNodeId: node.id,
      provider,
      sessionId: sessionHandle.sessionId,
      cwd,
      status: "idle",
      currentModeId: sessionHandle.currentModeId,
      currentModelId: sessionHandle.currentModelId,
      availableModes: sessionHandle.availableModes,
      availableModels: sessionHandle.availableModels,
      configOptions: sessionHandle.configOptions,
      lastError: null,
    });

    const active = { client, session };
    this.activeSessions.set(key, active);
    this.publish(project.id, { type: "session.updated", projectId: project.id, payload: session });
    return active;
  }

  private isSessionBusy(sessionKey: string): boolean {
    for (const activeRun of this.activeRuns.values()) {
      if (activeRun.sessionKey === sessionKey) {
        return true;
      }
    }
    return false;
  }

  private async failRun(
    projectId: string,
    taskNodeId: string,
    runId: string,
    mode: RunMode,
    error: unknown,
  ): Promise<void> {
    const message = error instanceof Error ? error.message : String(error);
    if (mode !== "chat") {
      this.database.updateTaskNode(taskNodeId, { status: "failed", resultSummary: message });
    }
    const run = this.database.updateRun(runId, { status: "failed", endedAt: now() });
    const sessionId = this.database.getRun(runId).sessionId;
    const event = this.database.addRunEvent({
      runId,
      projectId,
      taskNodeId,
      sessionId,
      type: "error",
      payload: { message },
    });

    this.publish(projectId, {
      type: "task.updated",
      projectId,
      payload: this.database.getTaskNode(taskNodeId),
    });
    this.publish(projectId, { type: "run.updated", projectId, payload: run });
    this.publish(projectId, { type: "run.event", projectId, payload: event });
  }

  private publish(projectId: string, event: AppEvent): void {
    this.eventBus.publish(event);
  }
}
