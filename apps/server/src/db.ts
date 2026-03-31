import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import type {
  InterfaceContract,
  PlannerDecomposition,
  Project,
  ProjectDetailResponse,
  ProjectStatus,
  ProviderStatus,
  ProviderType,
  Run,
  RunEvent,
  RunMode,
  RunStatus,
  SessionConfigOption,
  SessionModeOption,
  SessionModelOption,
  TaskNode,
  TaskNodeSession,
  TaskNodeSessionStatus,
  TaskNodeStatus,
  UpdateTaskNodeRequest,
} from "@agent-acp/shared";

interface ProjectRow {
  id: string;
  name: string;
  requirement: string;
  target_path: string;
  git_repo_path: string | null;
  default_provider: ProviderType;
  status: ProjectStatus;
  created_at: string;
  updated_at: string;
}

interface TaskNodeRow {
  id: string;
  project_id: string;
  parent_id: string | null;
  title: string;
  description: string;
  order_index: number;
  status: TaskNodeStatus;
  depends_on_json: string;
  inputs_json: string;
  outputs_json: string;
  interface_contracts_json: string;
  provider: ProviderType;
  plan_text: string | null;
  result_summary: string | null;
  created_at: string;
  updated_at: string;
}

interface TaskNodeSessionRow {
  id: string;
  project_id: string;
  task_node_id: string;
  provider: ProviderType;
  session_id: string;
  cwd: string;
  status: TaskNodeSessionStatus;
  current_mode_id: string | null;
  current_model_id: string | null;
  available_modes_json: string;
  available_models_json: string;
  config_options_json: string;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

interface RunRow {
  id: string;
  project_id: string;
  task_node_id: string;
  mode: RunMode;
  provider: ProviderType;
  session_id: string | null;
  status: RunStatus;
  started_at: string | null;
  ended_at: string | null;
  created_at: string;
  updated_at: string;
}

interface RunEventRow {
  id: string;
  run_id: string;
  project_id: string;
  task_node_id: string;
  session_id: string | null;
  type: RunEvent["type"];
  payload_json: string;
  created_at: string;
}

const now = (): string => new Date().toISOString();
const createId = (): string => crypto.randomUUID();
const parseJsonArray = <T>(value: string): T[] => JSON.parse(value) as T[];
const serializeJson = (value: unknown): string => JSON.stringify(value);

const toTaskNode = (row: TaskNodeRow): TaskNode => ({
  id: row.id,
  projectId: row.project_id,
  parentId: row.parent_id,
  title: row.title,
  description: row.description,
  order: row.order_index,
  status: row.status,
  dependsOn: parseJsonArray<string>(row.depends_on_json),
  inputs: parseJsonArray<string>(row.inputs_json),
  outputs: parseJsonArray<string>(row.outputs_json),
  interfaceContracts: parseJsonArray<InterfaceContract>(row.interface_contracts_json),
  provider: row.provider,
  planText: row.plan_text,
  resultSummary: row.result_summary,
  children: [],
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const toProject = (row: ProjectRow, nodes: TaskNode[]): Project => ({
  id: row.id,
  name: row.name,
  requirement: row.requirement,
  targetPath: row.target_path,
  gitRepoPath: row.git_repo_path,
  defaultProvider: row.default_provider,
  status: row.status,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  nodes,
});

const toTaskNodeSession = (row: TaskNodeSessionRow): TaskNodeSession => ({
  id: row.id,
  projectId: row.project_id,
  taskNodeId: row.task_node_id,
  provider: row.provider,
  sessionId: row.session_id,
  cwd: row.cwd,
  status: row.status,
  currentModeId: row.current_mode_id,
  currentModelId: row.current_model_id,
  availableModes: parseJsonArray<SessionModeOption>(row.available_modes_json),
  availableModels: parseJsonArray<SessionModelOption>(row.available_models_json),
  configOptions: parseJsonArray<SessionConfigOption>(row.config_options_json),
  lastError: row.last_error,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const toRun = (row: RunRow): Run => ({
  id: row.id,
  projectId: row.project_id,
  taskNodeId: row.task_node_id,
  mode: row.mode,
  provider: row.provider,
  sessionId: row.session_id,
  status: row.status,
  startedAt: row.started_at,
  endedAt: row.ended_at,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const toRunEvent = (row: RunEventRow): RunEvent => ({
  id: row.id,
  runId: row.run_id,
  projectId: row.project_id,
  taskNodeId: row.task_node_id,
  sessionId: row.session_id,
  type: row.type,
  payload: JSON.parse(row.payload_json) as Record<string, unknown>,
  createdAt: row.created_at,
});

const buildTree = (flatNodes: TaskNode[]): TaskNode[] => {
  const byId = new Map<string, TaskNode>();
  const roots: TaskNode[] = [];

  for (const node of flatNodes) {
    byId.set(node.id, { ...node, children: [] });
  }

  for (const node of byId.values()) {
    if (node.parentId) {
      byId.get(node.parentId)?.children.push(node);
    } else {
      roots.push(node);
    }
  }

  const sortNodes = (nodes: TaskNode[]): TaskNode[] =>
    nodes
      .sort((left, right) => left.order - right.order)
      .map((node) => ({ ...node, children: sortNodes(node.children) }));

  return sortNodes(roots);
};

export interface ProjectDetailRecord extends Omit<ProjectDetailResponse, "providerStatuses"> {
  providerStatuses: ProviderStatus[];
}

export class AppDatabase {
  private readonly db: Database.Database;

  constructor(databasePath: string) {
    fs.mkdirSync(path.dirname(databasePath), { recursive: true });
    this.db = new Database(databasePath);
    this.db.pragma("journal_mode = WAL");
    this.initialize();
  }

  close(): void {
    this.db.close();
  }

  private initialize(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        requirement TEXT NOT NULL,
        target_path TEXT NOT NULL,
        git_repo_path TEXT,
        default_provider TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS task_nodes (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        parent_id TEXT,
        title TEXT NOT NULL,
        description TEXT NOT NULL,
        order_index INTEGER NOT NULL,
        status TEXT NOT NULL,
        depends_on_json TEXT NOT NULL,
        inputs_json TEXT NOT NULL,
        outputs_json TEXT NOT NULL,
        interface_contracts_json TEXT NOT NULL,
        provider TEXT NOT NULL,
        plan_text TEXT,
        result_summary TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY(project_id) REFERENCES projects(id)
      );
      CREATE TABLE IF NOT EXISTS task_node_sessions (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        task_node_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        session_id TEXT NOT NULL,
        cwd TEXT NOT NULL,
        status TEXT NOT NULL,
        current_mode_id TEXT,
        current_model_id TEXT,
        available_modes_json TEXT NOT NULL,
        available_models_json TEXT NOT NULL,
        config_options_json TEXT NOT NULL,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(task_node_id, provider),
        FOREIGN KEY(project_id) REFERENCES projects(id),
        FOREIGN KEY(task_node_id) REFERENCES task_nodes(id)
      );
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        task_node_id TEXT NOT NULL,
        mode TEXT NOT NULL,
        provider TEXT NOT NULL,
        session_id TEXT,
        status TEXT NOT NULL,
        started_at TEXT,
        ended_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY(project_id) REFERENCES projects(id),
        FOREIGN KEY(task_node_id) REFERENCES task_nodes(id)
      );
      CREATE TABLE IF NOT EXISTS run_events (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        task_node_id TEXT NOT NULL,
        session_id TEXT,
        type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY(run_id) REFERENCES runs(id),
        FOREIGN KEY(project_id) REFERENCES projects(id),
        FOREIGN KEY(task_node_id) REFERENCES task_nodes(id)
      );
    `);
  }

  createProject(input: {
    name: string;
    requirement: string;
    targetPath: string;
    defaultProvider: ProviderType;
    nodes: PlannerDecomposition["nodes"];
  }): Project {
    const timestamp = now();
    const projectId = createId();
    const insertProject = this.db.prepare(`
      INSERT INTO projects (
        id, name, requirement, target_path, git_repo_path, default_provider, status, created_at, updated_at
      ) VALUES (
        @id, @name, @requirement, @target_path, @git_repo_path, @default_provider, @status, @created_at, @updated_at
      )
    `);
    const insertNode = this.db.prepare(`
      INSERT INTO task_nodes (
        id, project_id, parent_id, title, description, order_index, status, depends_on_json, inputs_json,
        outputs_json, interface_contracts_json, provider, plan_text, result_summary, created_at, updated_at
      ) VALUES (
        @id, @project_id, @parent_id, @title, @description, @order_index, @status, @depends_on_json, @inputs_json,
        @outputs_json, @interface_contracts_json, @provider, @plan_text, @result_summary, @created_at, @updated_at
      )
    `);

    this.db.transaction(() => {
      insertProject.run({
        id: projectId,
        name: input.name,
        requirement: input.requirement,
        target_path: input.targetPath,
        git_repo_path: null,
        default_provider: input.defaultProvider,
        status: "ready",
        created_at: timestamp,
        updated_at: timestamp,
      });

      const persistNodes = (nodes: PlannerDecomposition["nodes"], parentId: string | null): void => {
        for (const node of nodes) {
          const nodeId = createId();
          insertNode.run({
            id: nodeId,
            project_id: projectId,
            parent_id: parentId,
            title: node.title,
            description: node.description,
            order_index: node.order,
            status: "draft",
            depends_on_json: serializeJson(node.dependsOn),
            inputs_json: serializeJson(node.inputs),
            outputs_json: serializeJson(node.outputs),
            interface_contracts_json: serializeJson(
              node.interfaceContracts.map((contract: {
                name: string;
                kind: InterfaceContract["kind"];
                description: string;
                consumerNodeIds: string[];
              }) => ({
                ...contract,
                producerNodeId: nodeId,
              })),
            ),
            provider: node.provider,
            plan_text: null,
            result_summary: null,
            created_at: timestamp,
            updated_at: timestamp,
          });

          if (node.children.length > 0) {
            persistNodes(node.children, nodeId);
          }
        }
      };

      persistNodes(input.nodes, null);
    })();

    return this.getProjectRecord(projectId).project;
  }

  addChildNodes(taskNodeId: string, nodes: PlannerDecomposition["nodes"]): ProjectDetailRecord {
    const parent = this.getTaskNode(taskNodeId);
    const timestamp = now();
    const insertNode = this.db.prepare(`
      INSERT INTO task_nodes (
        id, project_id, parent_id, title, description, order_index, status, depends_on_json, inputs_json,
        outputs_json, interface_contracts_json, provider, plan_text, result_summary, created_at, updated_at
      ) VALUES (
        @id, @project_id, @parent_id, @title, @description, @order_index, @status, @depends_on_json, @inputs_json,
        @outputs_json, @interface_contracts_json, @provider, @plan_text, @result_summary, @created_at, @updated_at
      )
    `);

    this.db.transaction(() => {
      for (const node of nodes) {
        const nodeId = createId();
        insertNode.run({
          id: nodeId,
          project_id: parent.projectId,
          parent_id: taskNodeId,
          title: node.title,
          description: node.description,
          order_index: node.order,
          status: "draft",
          depends_on_json: serializeJson(node.dependsOn),
          inputs_json: serializeJson(node.inputs),
          outputs_json: serializeJson(node.outputs),
          interface_contracts_json: serializeJson(
            node.interfaceContracts.map((contract: {
              name: string;
              kind: InterfaceContract["kind"];
              description: string;
              consumerNodeIds: string[];
            }) => ({
              ...contract,
              producerNodeId: nodeId,
            })),
          ),
          provider: node.provider,
          plan_text: null,
          result_summary: null,
          created_at: timestamp,
          updated_at: timestamp,
        });
      }
    })();

    return this.getProjectRecord(parent.projectId);
  }

  getProjectRecord(projectId: string): ProjectDetailRecord {
    const projectRow = this.db.prepare("SELECT * FROM projects WHERE id = ?").get(projectId) as ProjectRow | undefined;
    if (!projectRow) {
      throw new Error(`Project ${projectId} not found`);
    }

    const taskRows = this.db
      .prepare("SELECT * FROM task_nodes WHERE project_id = ? ORDER BY order_index ASC, created_at ASC")
      .all(projectId) as TaskNodeRow[];
    const sessionRows = this.db
      .prepare("SELECT * FROM task_node_sessions WHERE project_id = ? ORDER BY updated_at DESC")
      .all(projectId) as TaskNodeSessionRow[];
    const runRows = this.db
      .prepare("SELECT * FROM runs WHERE project_id = ? ORDER BY created_at DESC")
      .all(projectId) as RunRow[];
    const eventRows = this.db
      .prepare("SELECT * FROM run_events WHERE project_id = ? ORDER BY created_at DESC LIMIT 400")
      .all(projectId) as RunEventRow[];

    return {
      project: toProject(projectRow, buildTree(taskRows.map(toTaskNode))),
      runs: runRows.map(toRun),
      runEvents: eventRows.reverse().map(toRunEvent),
      sessions: sessionRows.map(toTaskNodeSession),
      providerStatuses: [],
    };
  }

  getTaskNode(taskNodeId: string): TaskNode {
    const row = this.db.prepare("SELECT * FROM task_nodes WHERE id = ?").get(taskNodeId) as TaskNodeRow | undefined;
    if (!row) {
      throw new Error(`Task node ${taskNodeId} not found`);
    }
    return toTaskNode(row);
  }

  updateProject(projectId: string, patch: Partial<Pick<Project, "gitRepoPath" | "status">>): Project {
    const current = this.getProjectRecord(projectId).project;
    this.db.prepare(`
      UPDATE projects
      SET git_repo_path = @git_repo_path, status = @status, updated_at = @updated_at
      WHERE id = @id
    `).run({
      id: projectId,
      git_repo_path: patch.gitRepoPath ?? current.gitRepoPath,
      status: patch.status ?? current.status,
      updated_at: now(),
    });

    return this.getProjectRecord(projectId).project;
  }

  updateTaskNode(taskNodeId: string, patch: UpdateTaskNodeRequest): TaskNode {
    const current = this.getTaskNode(taskNodeId);
    this.db.prepare(`
      UPDATE task_nodes
      SET
        title = @title,
        description = @description,
        order_index = @order_index,
        status = @status,
        depends_on_json = @depends_on_json,
        inputs_json = @inputs_json,
        outputs_json = @outputs_json,
        interface_contracts_json = @interface_contracts_json,
        provider = @provider,
        plan_text = @plan_text,
        result_summary = @result_summary,
        updated_at = @updated_at
      WHERE id = @id
    `).run({
      id: taskNodeId,
      title: patch.title ?? current.title,
      description: patch.description ?? current.description,
      order_index: patch.order ?? current.order,
      status: patch.status ?? current.status,
      depends_on_json: serializeJson(patch.dependsOn ?? current.dependsOn),
      inputs_json: serializeJson(patch.inputs ?? current.inputs),
      outputs_json: serializeJson(patch.outputs ?? current.outputs),
      interface_contracts_json: serializeJson(patch.interfaceContracts ?? current.interfaceContracts),
      provider: patch.provider ?? current.provider,
      plan_text: patch.planText === undefined ? current.planText : patch.planText,
      result_summary: patch.resultSummary === undefined ? current.resultSummary : patch.resultSummary,
      updated_at: now(),
    });

    return this.getTaskNode(taskNodeId);
  }

  getTaskNodeSession(taskNodeId: string, provider: ProviderType): TaskNodeSession | undefined {
    const row = this.db
      .prepare("SELECT * FROM task_node_sessions WHERE task_node_id = ? AND provider = ?")
      .get(taskNodeId, provider) as TaskNodeSessionRow | undefined;
    return row ? toTaskNodeSession(row) : undefined;
  }

  upsertTaskNodeSession(input: {
    projectId: string;
    taskNodeId: string;
    provider: ProviderType;
    sessionId: string;
    cwd: string;
    status: TaskNodeSessionStatus;
    currentModeId?: string | null;
    currentModelId?: string | null;
    availableModes?: SessionModeOption[];
    availableModels?: SessionModelOption[];
    configOptions?: SessionConfigOption[];
    lastError?: string | null;
  }): TaskNodeSession {
    const current = this.getTaskNodeSession(input.taskNodeId, input.provider);
    const timestamp = now();
    const row = {
      id: current?.id ?? createId(),
      project_id: input.projectId,
      task_node_id: input.taskNodeId,
      provider: input.provider,
      session_id: input.sessionId,
      cwd: input.cwd,
      status: input.status,
      current_mode_id: input.currentModeId ?? current?.currentModeId ?? null,
      current_model_id: input.currentModelId ?? current?.currentModelId ?? null,
      available_modes_json: serializeJson(input.availableModes ?? current?.availableModes ?? []),
      available_models_json: serializeJson(input.availableModels ?? current?.availableModels ?? []),
      config_options_json: serializeJson(input.configOptions ?? current?.configOptions ?? []),
      last_error: input.lastError === undefined ? current?.lastError ?? null : input.lastError,
      created_at: current?.createdAt ?? timestamp,
      updated_at: timestamp,
    };

    this.db.prepare(`
      INSERT INTO task_node_sessions (
        id, project_id, task_node_id, provider, session_id, cwd, status, current_mode_id,
        current_model_id, available_modes_json, available_models_json, config_options_json, last_error,
        created_at, updated_at
      ) VALUES (
        @id, @project_id, @task_node_id, @provider, @session_id, @cwd, @status, @current_mode_id,
        @current_model_id, @available_modes_json, @available_models_json, @config_options_json, @last_error,
        @created_at, @updated_at
      )
      ON CONFLICT(task_node_id, provider) DO UPDATE SET
        session_id = excluded.session_id,
        cwd = excluded.cwd,
        status = excluded.status,
        current_mode_id = excluded.current_mode_id,
        current_model_id = excluded.current_model_id,
        available_modes_json = excluded.available_modes_json,
        available_models_json = excluded.available_models_json,
        config_options_json = excluded.config_options_json,
        last_error = excluded.last_error,
        updated_at = excluded.updated_at
    `).run(row);

    return this.getTaskNodeSession(input.taskNodeId, input.provider)!;
  }

  createRun(input: { projectId: string; taskNodeId: string; mode: RunMode; provider: ProviderType; sessionId?: string | null }): Run {
    const runId = createId();
    const timestamp = now();
    this.db.prepare(`
      INSERT INTO runs (
        id, project_id, task_node_id, mode, provider, session_id, status, started_at, ended_at, created_at, updated_at
      ) VALUES (
        @id, @project_id, @task_node_id, @mode, @provider, @session_id, @status, @started_at, @ended_at, @created_at, @updated_at
      )
    `).run({
      id: runId,
      project_id: input.projectId,
      task_node_id: input.taskNodeId,
      mode: input.mode,
      provider: input.provider,
      session_id: input.sessionId ?? null,
      status: "pending",
      started_at: null,
      ended_at: null,
      created_at: timestamp,
      updated_at: timestamp,
    });

    return this.getRun(runId);
  }

  getRun(runId: string): Run {
    const row = this.db.prepare("SELECT * FROM runs WHERE id = ?").get(runId) as RunRow | undefined;
    if (!row) {
      throw new Error(`Run ${runId} not found`);
    }
    return toRun(row);
  }

  updateRun(runId: string, patch: Partial<Pick<Run, "sessionId" | "status" | "startedAt" | "endedAt">>): Run {
    const current = this.getRun(runId);
    this.db.prepare(`
      UPDATE runs
      SET session_id = @session_id, status = @status, started_at = @started_at, ended_at = @ended_at, updated_at = @updated_at
      WHERE id = @id
    `).run({
      id: runId,
      session_id: patch.sessionId === undefined ? current.sessionId : patch.sessionId,
      status: patch.status ?? current.status,
      started_at: patch.startedAt === undefined ? current.startedAt : patch.startedAt,
      ended_at: patch.endedAt === undefined ? current.endedAt : patch.endedAt,
      updated_at: now(),
    });

    return this.getRun(runId);
  }

  addRunEvent(input: {
    runId: string;
    projectId: string;
    taskNodeId: string;
    sessionId?: string | null;
    type: RunEvent["type"];
    payload: Record<string, unknown>;
  }): RunEvent {
    const eventId = createId();
    const timestamp = now();
    this.db.prepare(`
      INSERT INTO run_events (id, run_id, project_id, task_node_id, session_id, type, payload_json, created_at)
      VALUES (@id, @run_id, @project_id, @task_node_id, @session_id, @type, @payload_json, @created_at)
    `).run({
      id: eventId,
      run_id: input.runId,
      project_id: input.projectId,
      task_node_id: input.taskNodeId,
      session_id: input.sessionId ?? null,
      type: input.type,
      payload_json: serializeJson(input.payload),
      created_at: timestamp,
    });

    return {
      id: eventId,
      runId: input.runId,
      projectId: input.projectId,
      taskNodeId: input.taskNodeId,
      sessionId: input.sessionId ?? null,
      type: input.type,
      payload: input.payload,
      createdAt: timestamp,
    };
  }
}
