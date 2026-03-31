import { createDeepAgent } from "deepagents";
import { ChatOpenAI } from "@langchain/openai";
import { plannerDecompositionSchema, type PlannerDecomposition, type TaskNode } from "@agent-acp/shared";

const decompositionSystemPrompt = `
You are the planning model for an engineering management platform.
Break a software requirement into an ordered task tree for a local coding agent workflow.

Rules:
- Return strict JSON only.
- Keep tasks implementation-oriented and serializable.
- Each task should be independently understandable.
- Use interfaceContracts to describe shared boundaries between tasks.
- Prefer 3-7 top-level tasks for a fresh requirement.
- Children should only be added when the parent needs further breakdown.
- Providers can be "codex" or "claude".
`;

const extractJson = (text: string): string => {
  const fencedMatch = text.match(/```json\s*([\s\S]*?)```/i);
  if (fencedMatch?.[1]) {
    return fencedMatch[1];
  }

  const firstBrace = text.indexOf("{");
  const lastBrace = text.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return text.slice(firstBrace, lastBrace + 1);
  }

  return text;
};

const buildFallbackDecomposition = (requirement: string): PlannerDecomposition => {
  const parts = requirement
    .split(/[\r\n]+|(?<=[。！？.!?])\s+/g)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  const normalized = parts.slice(0, 5);
  const nodes = (normalized.length > 0 ? normalized : [requirement]).map((part, index) => ({
    title: `阶段 ${index + 1}`,
    description: part,
    order: index,
    dependsOn: [],
    inputs: index === 0 ? ["原始需求"] : [`阶段 ${index} 输出`],
    outputs: [`阶段 ${index + 1} 输出`],
    interfaceContracts: [
      {
        name: `阶段 ${index + 1} 契约`,
        kind: "task" as const,
        description: `定义阶段 ${index + 1} 的输入输出边界`,
        consumerNodeIds: [],
      },
    ],
    provider: index % 2 === 0 ? ("codex" as const) : ("claude" as const),
    children: [],
  }));

  return {
    summary: "Fallback decomposition generated without external model access.",
    nodes,
  };
};

const flattenMessageContent = (content: unknown): string => {
  if (typeof content === "string") {
    return content;
  }

  if (Array.isArray(content)) {
    return content
      .map((item) => {
        if (typeof item === "string") {
          return item;
        }

        if (item && typeof item === "object" && "text" in item) {
          return String((item as { text: unknown }).text);
        }

        return "";
      })
      .join("\n");
  }

  return "";
};

export class PlannerService {
  private readonly structuredModel?: any;
  private readonly deepAgent?: any;

  constructor(options: { apiKey: string | undefined; model: string }) {
    if (options.apiKey) {
      const model = new ChatOpenAI({
        apiKey: options.apiKey,
        model: options.model,
        temperature: 0,
      });

      this.structuredModel = model.withStructuredOutput(plannerDecompositionSchema);
      this.deepAgent = createDeepAgent({
        model,
        systemPrompt: decompositionSystemPrompt,
      });
    }
  }

  async decomposeRequirement(requirement: string): Promise<PlannerDecomposition> {
    if (!this.structuredModel) {
      return buildFallbackDecomposition(requirement);
    }

    const result = await this.structuredModel.invoke([
      ["system", decompositionSystemPrompt],
      ["user", `拆解以下需求为一个有序任务树，并确保返回 JSON:\n${requirement}`],
    ]);

    return plannerDecompositionSchema.parse(result);
  }

  async decomposeTaskNode(node: TaskNode, projectRequirement: string): Promise<PlannerDecomposition> {
    if (!this.deepAgent) {
      return buildFallbackDecomposition(`${projectRequirement}\n${node.title}\n${node.description}`);
    }

    const prompt = `
项目需求：
${projectRequirement}

父节点：
标题：${node.title}
描述：${node.description}
输入：${node.inputs.join(", ") || "无"}
输出：${node.outputs.join(", ") || "无"}

请继续拆分父节点，并返回严格 JSON，字段必须匹配 schema。
`;

    const result = await this.deepAgent.invoke({
      messages: [{ role: "user", content: prompt }],
    });

    const messageText = flattenMessageContent(
      (result as { messages?: Array<{ content?: unknown }> }).messages?.at(-1)?.content,
    );

    return plannerDecompositionSchema.parse(JSON.parse(extractJson(messageText)));
  }
}
