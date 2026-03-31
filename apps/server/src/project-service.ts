import {
  createProjectRequestSchema,
  decomposeRequirementRequestSchema,
  sessionModeRequestSchema,
  sessionModelRequestSchema,
  taskNodeChatRequestSchema,
  updateTaskNodeRequestSchema,
  type PlannerDecomposition,
  type Project,
  type ProjectDetailResponse,
  type Run,
  type TaskNode,
  type TaskNodeSession,
} from "@agent-acp/shared";
import { AppDatabase } from "./db.js";
import { ProjectEventBus } from "./event-bus.js";
import { GitService } from "./git-service.js";
import { RunOrchestrator } from "./orchestrator.js";
import { PlannerService } from "./planner.js";

const flattenTree = (nodes: TaskNode[]): TaskNode[] =>
  nodes.flatMap((node) => [node, ...flattenTree(node.children)]);

export class ProjectService {
  constructor(
    private readonly database: AppDatabase,
    private readonly planner: PlannerService,
    private readonly gitService: GitService,
    private readonly orchestrator: RunOrchestrator,
    private readonly eventBus: ProjectEventBus,
  ) {}

  async decomposeRequirement(input: unknown): Promise<PlannerDecomposition> {
    const payload = decomposeRequirementRequestSchema.parse(input);
    return this.planner.decomposeRequirement(payload.requirement);
  }

  createProject(input: unknown): Project {
    const payload = createProjectRequestSchema.parse(input);
    const project = this.database.createProject(payload);
    this.eventBus.publish({ type: "project.updated", projectId: project.id, payload: project });
    return project;
  }

  getProjectDetail(projectId: string): ProjectDetailResponse {
    const detail = this.database.getProjectRecord(projectId);
    return {
      ...detail,
      providerStatuses: this.orchestrator.getProviderStatuses(),
    };
  }

  async initializeRepository(projectId: string): Promise<Project> {
    const detail = this.getProjectDetail(projectId);
    const repoPath = await this.gitService.initializeRepository(detail.project.targetPath);
    const project = this.database.updateProject(projectId, {
      gitRepoPath: repoPath,
      status: "repo_initialized",
    });
    this.eventBus.publish({ type: "project.updated", projectId, payload: project });
    return project;
  }

  updateTaskNode(taskNodeId: string, input: unknown): TaskNode {
    const payload = updateTaskNodeRequestSchema.parse(input);
    const node = this.database.updateTaskNode(taskNodeId, payload);
    this.eventBus.publish({ type: "task.updated", projectId: node.projectId, payload: node });
    return node;
  }

  async decomposeTaskNode(taskNodeId: string): Promise<ProjectDetailResponse> {
    const node = this.database.getTaskNode(taskNodeId);
    const detail = this.getProjectDetail(node.projectId);
    const decomposition = await this.planner.decomposeTaskNode(node, detail.project.requirement);
    this.database.addChildNodes(taskNodeId, decomposition.nodes);
    const updated = this.getProjectDetail(node.projectId);
    this.eventBus.publish({ type: "project.updated", projectId: node.projectId, payload: updated.project });
    return updated;
  }

  planTaskNode(taskNodeId: string): Run {
    const node = this.database.getTaskNode(taskNodeId);
    const project = this.getProjectDetail(node.projectId).project;
    if (!project.gitRepoPath) {
      throw new Error("Project repository has not been initialized");
    }
    return this.orchestrator.runNode(project, node, "plan");
  }

  approvePlan(taskNodeId: string): TaskNode {
    const node = this.database.updateTaskNode(taskNodeId, { status: "approved" });
    this.eventBus.publish({ type: "task.updated", projectId: node.projectId, payload: node });
    return node;
  }

  executeTaskNode(taskNodeId: string): Run {
    const node = this.database.getTaskNode(taskNodeId);
    const project = this.getProjectDetail(node.projectId).project;

    if (!project.gitRepoPath) {
      throw new Error("Project repository has not been initialized");
    }
    if (node.status !== "approved") {
      throw new Error("Task node must be approved before execution");
    }

    return this.orchestrator.runNode(project, node, "execute");
  }

  chatTaskNode(taskNodeId: string, input: unknown): Run {
    const payload = taskNodeChatRequestSchema.parse(input);
    const node = this.database.getTaskNode(taskNodeId);
    const project = this.getProjectDetail(node.projectId).project;
    return this.orchestrator.chatNode(project, node, {
      ...(payload.provider ? { provider: payload.provider } : {}),
      message: payload.message,
      ...(payload.mode ? { mode: payload.mode } : {}),
    });
  }

  async getTaskNodeSession(taskNodeId: string, provider?: TaskNode["provider"]): Promise<TaskNodeSession> {
    const node = this.database.getTaskNode(taskNodeId);
    const project = this.getProjectDetail(node.projectId).project;
    return this.orchestrator.getOrCreateSession(project, node, provider ?? node.provider);
  }

  async setTaskNodeSessionMode(taskNodeId: string, input: unknown): Promise<TaskNodeSession> {
    const payload = sessionModeRequestSchema.parse(input);
    const node = this.database.getTaskNode(taskNodeId);
    const project = this.getProjectDetail(node.projectId).project;
    return this.orchestrator.setSessionMode(project, node, payload.provider ?? node.provider, payload.modeId);
  }

  async setTaskNodeSessionModel(taskNodeId: string, input: unknown): Promise<TaskNodeSession> {
    const payload = sessionModelRequestSchema.parse(input);
    const node = this.database.getTaskNode(taskNodeId);
    const project = this.getProjectDetail(node.projectId).project;
    return this.orchestrator.setSessionModel(project, node, payload.provider ?? node.provider, payload.modelId);
  }

  async cancelRun(runId: string): Promise<Run> {
    return this.orchestrator.cancelRun(runId);
  }

  findFirstExecutableNode(projectId: string): TaskNode | undefined {
    const detail = this.getProjectDetail(projectId);
    const allNodes = flattenTree(detail.project.nodes);
    const byId = new Map(allNodes.map((node) => [node.id, node]));

    return allNodes
      .filter((node) => node.children.length === 0)
      .sort((left, right) => left.order - right.order)
      .find((node) =>
        node.status === "approved" &&
        node.dependsOn.every(
          (dependency: string) => byId.get(dependency)?.status === "completed" || !byId.has(dependency),
        )
      );
  }
}
