import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ProjectDetailResponse, Run } from "@agent-acp/shared";
import { loadConfig } from "../src/config.js";
import { buildApp } from "../src/app.js";

const poll = async <T>(fn: () => Promise<T>, predicate: (value: T) => boolean): Promise<T> => {
  for (let index = 0; index < 50; index += 1) {
    const result = await fn();
    if (predicate(result)) {
      return result;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Polling timed out");
};

describe("AgentACP server", () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "agent-acp-"));
  const mockAcpPath = path.resolve(process.cwd(), "test", "fixtures", "mock-acp.mjs");
  const envSnapshot = { ...process.env };
  const appsToClose: Array<{ close: () => Promise<void> }> = [];

  beforeAll(() => {
    process.env.DATABASE_PATH = path.join(tempRoot, "test.sqlite");
    process.env.DATA_DIR = path.join(tempRoot, "data");
    process.env.WORKSPACE_ROOT = path.join(tempRoot, "workspaces");
    process.env.CODEX_ACP_COMMAND = "node";
    process.env.CODEX_ACP_ARGS = JSON.stringify([mockAcpPath]);
    process.env.CLAUDE_ACP_COMMAND = "node";
    process.env.CLAUDE_ACP_ARGS = JSON.stringify([mockAcpPath]);
    delete process.env.OPENAI_API_KEY;
    process.env.CODEX_API_KEY = "test-codex-key";
    process.env.ANTHROPIC_API_KEY = "test-anthropic-key";
  });

  afterAll(async () => {
    for (const app of appsToClose) {
      await app.close();
    }
    fs.rmSync(tempRoot, { recursive: true, force: true });
    for (const key of Object.keys(process.env)) {
      if (!(key in envSnapshot)) {
        delete process.env[key];
      }
    }
    Object.assign(process.env, envSnapshot);
  });

  it("uses npx-based defaults for codex and claude providers", () => {
    const current = {
      CODEX_ACP_COMMAND: process.env.CODEX_ACP_COMMAND,
      CODEX_ACP_ARGS: process.env.CODEX_ACP_ARGS,
      CLAUDE_ACP_COMMAND: process.env.CLAUDE_ACP_COMMAND,
      CLAUDE_ACP_ARGS: process.env.CLAUDE_ACP_ARGS,
    };

    delete process.env.CODEX_ACP_COMMAND;
    delete process.env.CODEX_ACP_ARGS;
    delete process.env.CLAUDE_ACP_COMMAND;
    delete process.env.CLAUDE_ACP_ARGS;

    const config = loadConfig();
    expect(config.providerConfigs.find((item) => item.type === "codex")).toMatchObject({
      command: "npx",
      args: ["@zed-industries/codex-acp"],
    });
    expect(config.providerConfigs.find((item) => item.type === "claude")).toMatchObject({
      command: "npx",
      args: ["@zed-industries/claude-agent-acp"],
    });

    Object.assign(process.env, current);
  });

  it("reuses node sessions across plan, execute, chat, and session controls", async () => {
    const { app } = await buildApp();
    appsToClose.push(app);
    await app.ready();

    const decompositionResponse = await app.inject({
      method: "POST",
      url: "/api/requirements/decompose",
      payload: {
        requirement: "构建管理平台。拆解任务。执行计划。",
        defaultProvider: "codex",
      },
    });

    expect(decompositionResponse.statusCode).toBe(200);
    const decomposition = decompositionResponse.json();

    const projectResponse = await app.inject({
      method: "POST",
      url: "/api/projects",
      payload: {
        name: "Test Project",
        requirement: "构建管理平台。拆解任务。执行计划。",
        targetPath: path.join(tempRoot, "repo"),
        defaultProvider: "codex",
        nodes: decomposition.nodes,
      },
    });

    expect(projectResponse.statusCode).toBe(201);
    const project = projectResponse.json();

    const repoInitResponse = await app.inject({
      method: "POST",
      url: `/api/projects/${project.id}/repo-init`,
    });
    expect(repoInitResponse.statusCode).toBe(200);

    const detailResponse = await app.inject({
      method: "GET",
      url: `/api/projects/${project.id}`,
    });
    const detail = detailResponse.json() as ProjectDetailResponse;
    const nodeId = detail.project.nodes[0].id;

    const planResponse = await app.inject({
      method: "POST",
      url: `/api/task-nodes/${nodeId}/plan`,
    });
    expect(planResponse.statusCode).toBe(202);

    const plannedDetail = await poll(
      async () => (await app.inject({ method: "GET", url: `/api/projects/${project.id}` })).json() as ProjectDetailResponse,
      (value) => value.project.nodes[0].status === "planned",
    );
    expect(plannedDetail.project.nodes[0].planText).toContain("Mock plan output");
    expect(plannedDetail.sessions).toHaveLength(1);
    expect(plannedDetail.runEvents.some((event) => event.type === "tool_call")).toBe(true);
    expect(plannedDetail.runEvents.some((event) => event.type === "plan")).toBe(true);
    expect(plannedDetail.runEvents.some((event) => event.type === "usage")).toBe(true);
    expect(plannedDetail.runEvents.some((event) => event.type === "permission_request")).toBe(true);

    const initialSessionId = plannedDetail.sessions[0]!.sessionId;

    const approveResponse = await app.inject({
      method: "POST",
      url: `/api/task-nodes/${nodeId}/approve-plan`,
    });
    expect(approveResponse.statusCode).toBe(200);

    const executeResponse = await app.inject({
      method: "POST",
      url: `/api/task-nodes/${nodeId}/execute`,
    });
    expect(executeResponse.statusCode).toBe(202);

    const executedDetail = await poll(
      async () => (await app.inject({ method: "GET", url: `/api/projects/${project.id}` })).json() as ProjectDetailResponse,
      (value) => value.project.nodes[0].status === "completed",
    );
    expect(executedDetail.project.nodes[0].resultSummary).toContain("Mock execution output");
    expect(executedDetail.sessions[0]!.sessionId).toBe(initialSessionId);

    const modeResponse = await app.inject({
      method: "POST",
      url: `/api/task-nodes/${nodeId}/session/mode`,
      payload: { modeId: "plan" },
    });
    expect(modeResponse.statusCode).toBe(200);

    const modelResponse = await app.inject({
      method: "POST",
      url: `/api/task-nodes/${nodeId}/session/model`,
      payload: { modelId: "mock-fast" },
    });
    expect(modelResponse.statusCode).toBe(200);

    const sessionResponse = await app.inject({
      method: "GET",
      url: `/api/task-nodes/${nodeId}/session`,
    });
    expect(sessionResponse.statusCode).toBe(200);
    const session = sessionResponse.json();
    expect(session.sessionId).toBe(initialSessionId);
    expect(session.currentModeId).toBe("plan");
    expect(session.currentModelId).toBe("mock-fast");

    const chatResponse = await app.inject({
      method: "POST",
      url: `/api/task-nodes/${nodeId}/chat`,
      payload: { message: "请解释刚才做了什么" },
    });
    expect(chatResponse.statusCode).toBe(202);

    const chattedDetail = await poll(
      async () => (await app.inject({ method: "GET", url: `/api/projects/${project.id}` })).json() as ProjectDetailResponse,
      (value) => value.runs.some((run) => run.mode === "chat" && run.status === "completed"),
    );
    expect(chattedDetail.sessions[0]!.sessionId).toBe(initialSessionId);
    expect(chattedDetail.runEvents.some((event) => event.type === "agent_thought_chunk")).toBe(true);
    expect(chattedDetail.runEvents.some((event) => String(event.payload.text ?? "").includes("Mock chat response"))).toBe(true);
  }, 15000);

  it("reports provider availability based on auth env vars", async () => {
    const previousOpenAi = process.env.OPENAI_API_KEY;
    const previousCodex = process.env.CODEX_API_KEY;
    delete process.env.OPENAI_API_KEY;
    delete process.env.CODEX_API_KEY;

    const { app } = await buildApp();
    appsToClose.push(app);
    await app.ready();

    const decompositionResponse = await app.inject({
      method: "POST",
      url: "/api/requirements/decompose",
      payload: {
        requirement: "只需要一个任务。",
        defaultProvider: "codex",
      },
    });
    const decomposition = decompositionResponse.json();

    const projectResponse = await app.inject({
      method: "POST",
      url: "/api/projects",
      payload: {
        name: "Auth Project",
        requirement: "只需要一个任务。",
        targetPath: path.join(tempRoot, "repo-auth"),
        defaultProvider: "codex",
        nodes: decomposition.nodes,
      },
    });
    const project = projectResponse.json();

    const detailResponse = await app.inject({
      method: "GET",
      url: `/api/projects/${project.id}`,
    });
    const detail = detailResponse.json() as ProjectDetailResponse;
    expect(detail.providerStatuses.find((item) => item.type === "codex")?.available).toBe(false);

    if (previousOpenAi === undefined) {
      delete process.env.OPENAI_API_KEY;
    } else {
      process.env.OPENAI_API_KEY = previousOpenAi;
    }
    if (previousCodex === undefined) {
      delete process.env.CODEX_API_KEY;
    } else {
      process.env.CODEX_API_KEY = previousCodex;
    }
  });

  it("keeps session metadata when cancelling an active run", async () => {
    const { app } = await buildApp();
    appsToClose.push(app);
    await app.ready();

    const decompositionResponse = await app.inject({
      method: "POST",
      url: "/api/requirements/decompose",
      payload: {
        requirement: "创建一个会话。",
        defaultProvider: "codex",
      },
    });
    const decomposition = decompositionResponse.json();

    const projectResponse = await app.inject({
      method: "POST",
      url: "/api/projects",
      payload: {
        name: "Cancel Project",
        requirement: "创建一个会话。",
        targetPath: path.join(tempRoot, "repo-cancel"),
        defaultProvider: "codex",
        nodes: decomposition.nodes,
      },
    });
    const project = projectResponse.json();

    await app.inject({
      method: "POST",
      url: `/api/projects/${project.id}/repo-init`,
    });

    const detail = (await app.inject({ method: "GET", url: `/api/projects/${project.id}` })).json() as ProjectDetailResponse;
    const nodeId = detail.project.nodes[0].id;

    const chatResponse = await app.inject({
      method: "POST",
      url: `/api/task-nodes/${nodeId}/chat`,
      payload: { message: "slow chat please" },
    });
    expect(chatResponse.statusCode).toBe(202);
    const run = chatResponse.json() as Run;

    await poll(
      async () => (await app.inject({ method: "GET", url: `/api/projects/${project.id}` })).json() as ProjectDetailResponse,
      (value) => value.sessions.length > 0 || value.runs.some((entry) => entry.id === run.id && entry.status === "running"),
    );

    const cancelResponse = await app.inject({
      method: "POST",
      url: `/api/runs/${run.id}/cancel`,
    });
    expect(cancelResponse.statusCode).toBe(200);

    const cancelledDetail = await poll(
      async () => (await app.inject({ method: "GET", url: `/api/projects/${project.id}` })).json() as ProjectDetailResponse,
      (value) => value.runs.some((entry) => entry.id === run.id && entry.status === "cancelled"),
    );
    expect(cancelledDetail.sessions).toHaveLength(1);
    expect(cancelledDetail.sessions[0]!.sessionId).toBeTruthy();

    await new Promise((resolve) => setTimeout(resolve, 350));
  }, 15000);
});
