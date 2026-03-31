import { z } from "zod";

export const taskNodeStatusSchema = z.enum([
  "draft",
  "planned",
  "approved",
  "queued",
  "running",
  "completed",
  "failed",
  "blocked",
]);

export const providerTypeSchema = z.enum(["codex", "claude"]);

export const interfaceContractSchema = z.object({
  name: z.string().min(1),
  kind: z.enum(["api", "data", "event", "ui", "task", "test", "doc"]),
  description: z.string().min(1),
  producerNodeId: z.string().nullable(),
  consumerNodeIds: z.array(z.string()).default([]),
});

export const providerConfigSchema = z.object({
  id: z.string().min(1),
  type: providerTypeSchema,
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  env: z.record(z.string()).default({}),
  cwdStrategy: z.enum(["project-root", "custom-path"]).default("project-root"),
  customCwd: z.string().nullable().default(null),
});

export const providerStatusSchema = z.object({
  id: z.string().min(1),
  type: providerTypeSchema,
  available: z.boolean(),
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  reason: z.string().nullable().default(null),
});

export const projectStatusSchema = z.enum([
  "draft",
  "ready",
  "repo_initialized",
  "running",
  "completed",
  "failed",
]);

export const taskNodeSchema: z.ZodType<any> = z.lazy(() =>
  z.object({
    id: z.string().min(1),
    projectId: z.string().min(1),
    parentId: z.string().nullable(),
    title: z.string().min(1),
    description: z.string().min(1),
    order: z.number().int().nonnegative(),
    status: taskNodeStatusSchema,
    dependsOn: z.array(z.string()).default([]),
    inputs: z.array(z.string()).default([]),
    outputs: z.array(z.string()).default([]),
    interfaceContracts: z.array(interfaceContractSchema).default([]),
    provider: providerTypeSchema,
    planText: z.string().nullable(),
    resultSummary: z.string().nullable(),
    children: z.array(taskNodeSchema).default([]),
    createdAt: z.string(),
    updatedAt: z.string(),
  }),
);

export const projectSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  requirement: z.string().min(1),
  targetPath: z.string().min(1),
  gitRepoPath: z.string().nullable(),
  defaultProvider: providerTypeSchema,
  status: projectStatusSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
  nodes: z.array(taskNodeSchema).default([]),
});

export const runModeSchema = z.enum(["plan", "execute", "chat"]);

export const runStatusSchema = z.enum([
  "pending",
  "running",
  "completed",
  "failed",
  "cancelled",
]);

export const sessionModeOptionSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().nullable().default(null),
});

export const sessionModelOptionSchema = z.object({
  modelId: z.string().min(1),
  name: z.string().min(1),
  description: z.string().nullable().default(null),
});

export const sessionConfigSelectOptionSchema = z.object({
  value: z.string().min(1),
  name: z.string().min(1),
  description: z.string().nullable().default(null),
});

export const sessionConfigOptionSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().nullable().default(null),
  category: z.string().nullable().default(null),
  type: z.string().min(1),
  currentValue: z.unknown().nullable().default(null),
  options: z.array(sessionConfigSelectOptionSchema).default([]),
});

export const taskNodeSessionStatusSchema = z.enum(["idle", "running", "error", "closed"]);

export const taskNodeSessionSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  taskNodeId: z.string().min(1),
  provider: providerTypeSchema,
  sessionId: z.string().min(1),
  cwd: z.string().min(1),
  status: taskNodeSessionStatusSchema,
  currentModeId: z.string().nullable(),
  currentModelId: z.string().nullable(),
  availableModes: z.array(sessionModeOptionSchema).default([]),
  availableModels: z.array(sessionModelOptionSchema).default([]),
  configOptions: z.array(sessionConfigOptionSchema).default([]),
  lastError: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const runSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  taskNodeId: z.string().min(1),
  mode: runModeSchema,
  provider: providerTypeSchema,
  sessionId: z.string().nullable(),
  status: runStatusSchema,
  startedAt: z.string().nullable(),
  endedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const runEventTypeSchema = z.enum([
  "info",
  "agent_message_chunk",
  "agent_thought_chunk",
  "user_message_chunk",
  "tool_call",
  "tool_call_update",
  "plan",
  "usage",
  "mode_update",
  "session_info",
  "config_option_update",
  "available_commands",
  "permission_request",
  "error",
  "complete",
]);

export const runEventSchema = z.object({
  id: z.string().min(1),
  runId: z.string().min(1),
  projectId: z.string().min(1),
  taskNodeId: z.string().min(1),
  sessionId: z.string().nullable(),
  type: runEventTypeSchema,
  payload: z.record(z.unknown()),
  createdAt: z.string(),
});

export const decomposeRequirementRequestSchema = z.object({
  requirement: z.string().min(1),
  defaultProvider: providerTypeSchema.default("codex"),
});

export const plannerTaskNodeInputSchema: z.ZodType<any> = z.lazy(() =>
  z.object({
    title: z.string().min(1),
    description: z.string().min(1),
    order: z.number().int().nonnegative(),
    dependsOn: z.array(z.string()).default([]),
    inputs: z.array(z.string()).default([]),
    outputs: z.array(z.string()).default([]),
    interfaceContracts: z.array(interfaceContractSchema.omit({ producerNodeId: true })).default([]),
    provider: providerTypeSchema.default("codex"),
    children: z.array(plannerTaskNodeInputSchema).default([]),
  }),
);

export const plannerDecompositionSchema = z.object({
  summary: z.string().min(1),
  nodes: z.array(plannerTaskNodeInputSchema).min(1),
});

export const createProjectRequestSchema = z.object({
  name: z.string().min(1),
  requirement: z.string().min(1),
  targetPath: z.string().min(1),
  defaultProvider: providerTypeSchema,
  nodes: z.array(plannerTaskNodeInputSchema).min(1),
});

export const updateTaskNodeRequestSchema = z.object({
  title: z.string().min(1).optional(),
  description: z.string().min(1).optional(),
  order: z.number().int().nonnegative().optional(),
  status: taskNodeStatusSchema.optional(),
  dependsOn: z.array(z.string()).optional(),
  inputs: z.array(z.string()).optional(),
  outputs: z.array(z.string()).optional(),
  interfaceContracts: z.array(interfaceContractSchema).optional(),
  provider: providerTypeSchema.optional(),
  planText: z.string().nullable().optional(),
  resultSummary: z.string().nullable().optional(),
});

export const taskNodeChatRequestSchema = z.object({
  provider: providerTypeSchema.optional(),
  message: z.string().min(1),
  mode: z.string().min(1).optional(),
});

export const sessionModeRequestSchema = z.object({
  modeId: z.string().min(1),
  provider: providerTypeSchema.optional(),
});

export const sessionModelRequestSchema = z.object({
  modelId: z.string().min(1),
  provider: providerTypeSchema.optional(),
});

export const projectDetailSchema = z.object({
  project: projectSchema,
  runs: z.array(runSchema),
  runEvents: z.array(runEventSchema),
  sessions: z.array(taskNodeSessionSchema),
  providerStatuses: z.array(providerStatusSchema),
});

export const appEventSchema = z.object({
  type: z.enum([
    "project.updated",
    "task.updated",
    "run.created",
    "run.updated",
    "run.event",
    "session.updated",
  ]),
  projectId: z.string().min(1),
  payload: z.record(z.unknown()),
});

export type TaskNodeStatus = z.infer<typeof taskNodeStatusSchema>;
export type ProviderType = z.infer<typeof providerTypeSchema>;
export type InterfaceContract = z.infer<typeof interfaceContractSchema>;
export type ProviderConfig = z.infer<typeof providerConfigSchema>;
export type ProviderStatus = z.infer<typeof providerStatusSchema>;
export type ProjectStatus = z.infer<typeof projectStatusSchema>;
export type TaskNode = z.infer<typeof taskNodeSchema>;
export type Project = z.infer<typeof projectSchema>;
export type RunMode = z.infer<typeof runModeSchema>;
export type RunStatus = z.infer<typeof runStatusSchema>;
export type SessionModeOption = z.infer<typeof sessionModeOptionSchema>;
export type SessionModelOption = z.infer<typeof sessionModelOptionSchema>;
export type SessionConfigSelectOption = z.infer<typeof sessionConfigSelectOptionSchema>;
export type SessionConfigOption = z.infer<typeof sessionConfigOptionSchema>;
export type TaskNodeSessionStatus = z.infer<typeof taskNodeSessionStatusSchema>;
export type TaskNodeSession = z.infer<typeof taskNodeSessionSchema>;
export type Run = z.infer<typeof runSchema>;
export type RunEventType = z.infer<typeof runEventTypeSchema>;
export type RunEvent = z.infer<typeof runEventSchema>;
export type DecomposeRequirementRequest = z.infer<typeof decomposeRequirementRequestSchema>;
export type PlannerDecomposition = z.infer<typeof plannerDecompositionSchema>;
export type CreateProjectRequest = z.infer<typeof createProjectRequestSchema>;
export type UpdateTaskNodeRequest = z.infer<typeof updateTaskNodeRequestSchema>;
export type TaskNodeChatRequest = z.infer<typeof taskNodeChatRequestSchema>;
export type SessionModeRequest = z.infer<typeof sessionModeRequestSchema>;
export type SessionModelRequest = z.infer<typeof sessionModelRequestSchema>;
export type ProjectDetailResponse = z.infer<typeof projectDetailSchema>;
export type AppEvent = z.infer<typeof appEventSchema>;
