import { useEffect, useMemo, useState } from "react";
import type {
  PlannerDecomposition,
  Project,
  ProjectDetailResponse,
  ProviderStatus,
  Run,
  RunEvent,
  TaskNode,
  TaskNodeSession,
} from "@agent-acp/shared";

const defaultRequirement = `构建一个本地管理平台，用于拆解需求、创建 git 工程，并通过 Codex / Claude ACP 顺序执行计划与实现任务。`;
const defaultTargetPath = "D:\\Code\\AgentACP\\data\\demo-project";

const api = {
  async post<T>(url: string, body?: unknown): Promise<T> {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : null,
    });
    if (!response.ok) {
      throw new Error((await response.json()).error ?? `POST ${url} failed`);
    }
    return response.json() as Promise<T>;
  },
  async patch<T>(url: string, body: unknown): Promise<T> {
    const response = await fetch(url, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      throw new Error((await response.json()).error ?? `PATCH ${url} failed`);
    }
    return response.json() as Promise<T>;
  },
  async get<T>(url: string): Promise<T> {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error((await response.json()).error ?? `GET ${url} failed`);
    }
    return response.json() as Promise<T>;
  },
};

const flattenNodes = (nodes: TaskNode[]): TaskNode[] =>
  nodes.flatMap((node) => [node, ...flattenNodes(node.children)]);

const findNodeById = (nodes: TaskNode[], nodeId: string | null): TaskNode | null => {
  if (!nodeId) {
    return null;
  }
  return flattenNodes(nodes).find((node) => node.id === nodeId) ?? null;
};

const findFirstExecutableNode = (nodes: TaskNode[]): TaskNode | undefined => {
  const flatNodes = flattenNodes(nodes);
  const byId = new Map(flatNodes.map((node) => [node.id, node]));
  return flatNodes
    .filter((node) => node.children.length === 0)
    .sort((left, right) => left.order - right.order)
    .find((node) =>
      node.status === "approved" &&
      node.dependsOn.every((dependency: string) => byId.get(dependency)?.status === "completed" || !byId.has(dependency)),
    );
};

const extractEventText = (event: RunEvent): string => {
  const payload = event.payload;
  if (typeof payload.text === "string") {
    return payload.text;
  }
  if (typeof payload.message === "string") {
    return payload.message;
  }
  if (typeof payload.output === "string") {
    return payload.output;
  }
  if (Array.isArray(payload.content)) {
    return payload.content
      .map((item) => (item && typeof item === "object" && "content" in item ? JSON.stringify(item) : String(item)))
      .join("\n");
  }
  return "";
};

const EventCard = ({ event }: { event: RunEvent }) => {
  const text = extractEventText(event);

  if (event.type === "plan" && Array.isArray(event.payload.entries)) {
    return (
      <article className="event-card">
        <div className="event-card__header">
          <strong>Plan</strong>
          <span>{new Date(event.createdAt).toLocaleTimeString()}</span>
        </div>
        <ul className="plan-list">
          {event.payload.entries.map((entry, index) => (
            <li key={`${event.id}-${index}`}>
              <strong>{String((entry as { status?: unknown }).status ?? "pending")}</strong>
              <span>{String((entry as { content?: unknown; step?: unknown }).content ?? (entry as { step?: unknown }).step ?? "")}</span>
            </li>
          ))}
        </ul>
      </article>
    );
  }

  if (event.type === "tool_call" || event.type === "tool_call_update") {
    return (
      <article className="event-card event-card--tool">
        <div className="event-card__header">
          <strong>{String(event.payload.title ?? event.type)}</strong>
          <span>{String(event.payload.status ?? "pending")}</span>
        </div>
        {text ? <pre className="event-card__pre">{text}</pre> : null}
        <details>
          <summary>原始数据</summary>
          <pre className="event-card__pre">{JSON.stringify(event.payload, null, 2)}</pre>
        </details>
      </article>
    );
  }

  if (event.type === "usage") {
    return (
      <article className="event-card">
        <div className="event-card__header">
          <strong>Usage</strong>
          <span>{new Date(event.createdAt).toLocaleTimeString()}</span>
        </div>
        <p className="event-card__text">
          used {String(event.payload.used ?? "-")} / {String(event.payload.size ?? "-")}
          {" · "}
          {String((event.payload.cost as { amount?: unknown })?.amount ?? "-")}{" "}
          {String((event.payload.cost as { currency?: unknown })?.currency ?? "")}
        </p>
      </article>
    );
  }

  if (event.type === "permission_request") {
    return (
      <article className="event-card event-card--warning">
        <div className="event-card__header">
          <strong>Permission Request</strong>
          <span>{new Date(event.createdAt).toLocaleTimeString()}</span>
        </div>
        <pre className="event-card__pre">{JSON.stringify(event.payload, null, 2)}</pre>
      </article>
    );
  }

  return (
    <article className={`event-card event-card--${event.type}`}>
      <div className="event-card__header">
        <strong>{event.type}</strong>
        <span>{new Date(event.createdAt).toLocaleTimeString()}</span>
      </div>
      {text ? <p className="event-card__text">{text}</p> : null}
      <details>
        <summary>原始数据</summary>
        <pre className="event-card__pre">{JSON.stringify(event.payload, null, 2)}</pre>
      </details>
    </article>
  );
};

const ProviderBadge = ({ provider }: { provider: ProviderStatus }) => (
  <div className={`provider-pill provider-pill--${provider.available ? "available" : "blocked"}`}>
    <strong>{provider.type}</strong>
    <span>{provider.available ? "可用" : provider.reason}</span>
    <code>
      {provider.command} {provider.args.join(" ")}
    </code>
  </div>
);

const TreeNodeEditor = ({
  node,
  depth,
  selectedNodeId,
  onSelect,
  onSave,
  onDecompose,
  onPlan,
  onApprove,
  onExecute,
}: {
  node: TaskNode;
  depth: number;
  selectedNodeId: string | null;
  onSelect: (nodeId: string) => void;
  onSave: (nodeId: string, patch: Partial<TaskNode>) => Promise<void>;
  onDecompose: (nodeId: string) => Promise<void>;
  onPlan: (nodeId: string) => Promise<void>;
  onApprove: (nodeId: string) => Promise<void>;
  onExecute: (nodeId: string) => Promise<void>;
}) => {
  const [title, setTitle] = useState(node.title);
  const [description, setDescription] = useState(node.description);
  const [provider, setProvider] = useState(node.provider);

  useEffect(() => {
    setTitle(node.title);
    setDescription(node.description);
    setProvider(node.provider);
  }, [node.description, node.provider, node.title]);

  return (
    <div
      className={`tree-node ${selectedNodeId === node.id ? "tree-node--selected" : ""}`}
      style={{ marginLeft: depth * 18 }}
      onClick={() => onSelect(node.id)}
    >
      <div className="tree-node__header">
        <span className={`status-pill status-pill--${node.status}`}>{node.status}</span>
        <input
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          onClick={(event) => event.stopPropagation()}
        />
        <select
          value={provider}
          onChange={(event) => setProvider(event.target.value as TaskNode["provider"])}
          onClick={(event) => event.stopPropagation()}
        >
          <option value="codex">codex</option>
          <option value="claude">claude</option>
        </select>
      </div>
      <textarea
        value={description}
        onChange={(event) => setDescription(event.target.value)}
        rows={3}
        onClick={(event) => event.stopPropagation()}
      />
      <div className="tree-node__meta">
        <span>inputs: {node.inputs.join(", ") || "-"}</span>
        <span>outputs: {node.outputs.join(", ") || "-"}</span>
      </div>
      <div className="tree-node__actions" onClick={(event) => event.stopPropagation()}>
        <button onClick={() => onSave(node.id, { title, description, provider })}>保存</button>
        <button onClick={() => onDecompose(node.id)}>继续拆分</button>
        <button onClick={() => onPlan(node.id)}>Plan</button>
        <button onClick={() => onApprove(node.id)}>Approve</button>
        <button onClick={() => onExecute(node.id)}>Execute</button>
      </div>
      {node.planText ? <pre className="tree-node__pre">{node.planText}</pre> : null}
      {node.resultSummary ? <pre className="tree-node__pre">{node.resultSummary}</pre> : null}
      {node.children.map((child: TaskNode) => (
        <TreeNodeEditor
          key={child.id}
          node={child}
          depth={depth + 1}
          selectedNodeId={selectedNodeId}
          onSelect={onSelect}
          onSave={onSave}
          onDecompose={onDecompose}
          onPlan={onPlan}
          onApprove={onApprove}
          onExecute={onExecute}
        />
      ))}
    </div>
  );
};

export const App = () => {
  const [projectName, setProjectName] = useState("AgentACP MVP");
  const [targetPath, setTargetPath] = useState(defaultTargetPath);
  const [requirement, setRequirement] = useState(defaultRequirement);
  const [decomposition, setDecomposition] = useState<PlannerDecomposition | null>(null);
  const [detail, setDetail] = useState<ProjectDetailResponse | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [chatMessage, setChatMessage] = useState("请解释刚才的结果，并给出下一步建议。");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const rows = useMemo(() => (detail ? flattenNodes(detail.project.nodes) : []), [detail]);
  const selectedNode = useMemo(() => (detail ? findNodeById(detail.project.nodes, selectedNodeId) : null), [detail, selectedNodeId]);
  const selectedSession = useMemo(() => {
    if (!detail || !selectedNode) {
      return null;
    }
    return detail.sessions.find((session) => session.taskNodeId === selectedNode.id && session.provider === selectedNode.provider) ?? null;
  }, [detail, selectedNode]);
  const selectedEvents = useMemo(
    () => (detail && selectedNode ? detail.runEvents.filter((event) => event.taskNodeId === selectedNode.id) : []),
    [detail, selectedNode],
  );

  useEffect(() => {
    if (!selectedProjectId) {
      return;
    }

    const source = new EventSource(`/api/projects/${selectedProjectId}/events`);
    source.onmessage = () => {
      void refreshProject(selectedProjectId);
    };

    return () => source.close();
  }, [selectedProjectId]);

  useEffect(() => {
    if (!detail) {
      return;
    }
    if (!selectedNodeId || !findNodeById(detail.project.nodes, selectedNodeId)) {
      setSelectedNodeId(detail.project.nodes[0]?.id ?? null);
    }
  }, [detail, selectedNodeId]);

  const refreshProject = async (projectId: string) => {
    const next = await api.get<ProjectDetailResponse>(`/api/projects/${projectId}`);
    setDetail(next);
  };

  const handleDecompose = async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await api.post<PlannerDecomposition>("/api/requirements/decompose", {
        requirement,
        defaultProvider: "codex",
      });
      setDecomposition(result);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setLoading(false);
    }
  };

  const handleCreateProject = async () => {
    if (!decomposition) {
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const project = await api.post<Project>("/api/projects", {
        name: projectName,
        requirement,
        targetPath,
        defaultProvider: "codex",
        nodes: decomposition.nodes,
      });
      setSelectedProjectId(project.id);
      await refreshProject(project.id);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setLoading(false);
    }
  };

  const handleRepoInit = async () => {
    if (!detail) {
      return;
    }
    await api.post(`/api/projects/${detail.project.id}/repo-init`);
    await refreshProject(detail.project.id);
  };

  const handleSaveNode = async (nodeId: string, patch: Partial<TaskNode>) => {
    await api.patch(`/api/task-nodes/${nodeId}`, patch);
    if (detail) {
      await refreshProject(detail.project.id);
    }
  };

  const handleNodeDecompose = async (nodeId: string) => {
    await api.post(`/api/task-nodes/${nodeId}/decompose`);
    if (detail) {
      await refreshProject(detail.project.id);
    }
  };

  const handleNodePlan = async (nodeId: string) => {
    await api.post(`/api/task-nodes/${nodeId}/plan`);
    if (detail) {
      await refreshProject(detail.project.id);
    }
  };

  const handleNodeApprove = async (nodeId: string) => {
    await api.post(`/api/task-nodes/${nodeId}/approve-plan`);
    if (detail) {
      await refreshProject(detail.project.id);
    }
  };

  const handleNodeExecute = async (nodeId: string) => {
    await api.post(`/api/task-nodes/${nodeId}/execute`);
    if (detail) {
      await refreshProject(detail.project.id);
    }
  };

  const handleStartNext = async () => {
    if (!detail) {
      return;
    }
    const nextNode = findFirstExecutableNode(detail.project.nodes);
    if (!nextNode) {
      setError("没有可执行的已批准叶子节点");
      return;
    }
    await handleNodeExecute(nextNode.id);
  };

  const handleInitSession = async () => {
    if (!detail || !selectedNode) {
      return;
    }
    await api.get<TaskNodeSession>(`/api/task-nodes/${selectedNode.id}/session`);
    await refreshProject(detail.project.id);
  };

  const handleChat = async () => {
    if (!detail || !selectedNode || !chatMessage.trim()) {
      return;
    }
    await api.post(`/api/task-nodes/${selectedNode.id}/chat`, {
      message: chatMessage,
      provider: selectedNode.provider,
    });
    setChatMessage("");
    await refreshProject(detail.project.id);
  };

  const handleModeChange = async (modeId: string) => {
    if (!detail || !selectedNode) {
      return;
    }
    await api.post(`/api/task-nodes/${selectedNode.id}/session/mode`, {
      modeId,
      provider: selectedNode.provider,
    });
    await refreshProject(detail.project.id);
  };

  const handleModelChange = async (modelId: string) => {
    if (!detail || !selectedNode) {
      return;
    }
    await api.post(`/api/task-nodes/${selectedNode.id}/session/model`, {
      modelId,
      provider: selectedNode.provider,
    });
    await refreshProject(detail.project.id);
  };

  return (
    <main className="layout">
      <section className="panel hero">
        <div className="hero__copy">
          <p className="eyebrow">AgentACP Manager</p>
          <h1>需求拆解、工程创建、ACP 深度交互</h1>
          <p>
            统一编排 Planner、Codex ACP、Claude ACP。每个任务节点复用自己的 session，并把消息、工具调用、计划、
            权限和续聊交互集中展示。
          </p>
        </div>
        <div className="hero__stats">
          <div>
            <span>Planner</span>
            <strong>{decomposition ? decomposition.nodes.length : 0}</strong>
          </div>
          <div>
            <span>Projects</span>
            <strong>{detail ? 1 : 0}</strong>
          </div>
          <div>
            <span>Sessions</span>
            <strong>{detail?.sessions.length ?? 0}</strong>
          </div>
        </div>
      </section>

      <section className="panel">
        <div className="section-title">
          <h2>Provider 状态</h2>
        </div>
        <div className="provider-grid">
          {(detail?.providerStatuses ?? []).map((provider) => (
            <ProviderBadge key={provider.id} provider={provider} />
          ))}
        </div>
      </section>

      <section className="panel">
        <div className="section-title">
          <h2>需求录入</h2>
          <button onClick={handleDecompose} disabled={loading}>
            {loading ? "处理中..." : "拆解需求"}
          </button>
        </div>
        <div className="grid">
          <label>
            工程名称
            <input value={projectName} onChange={(event) => setProjectName(event.target.value)} />
          </label>
          <label>
            目标路径
            <input value={targetPath} onChange={(event) => setTargetPath(event.target.value)} />
          </label>
        </div>
        <label>
          原始需求
          <textarea value={requirement} onChange={(event) => setRequirement(event.target.value)} rows={7} />
        </label>
        {decomposition ? (
          <div className="callout">
            <p>{decomposition.summary}</p>
            <button onClick={handleCreateProject}>创建工程</button>
          </div>
        ) : null}
        {error ? <p className="error">{error}</p> : null}
      </section>

      <section className="panel two-column">
        <div>
          <div className="section-title">
            <h2>树编辑区</h2>
            <div className="inline-actions">
              <button onClick={handleRepoInit} disabled={!detail}>
                创建 git 工程
              </button>
              <button onClick={handleStartNext} disabled={!detail}>
                一键启动下一个节点
              </button>
            </div>
          </div>
          {detail ? (
            detail.project.nodes.map((node: TaskNode) => (
              <TreeNodeEditor
                key={node.id}
                node={node}
                depth={0}
                selectedNodeId={selectedNodeId}
                onSelect={setSelectedNodeId}
                onSave={handleSaveNode}
                onDecompose={handleNodeDecompose}
                onPlan={handleNodePlan}
                onApprove={handleNodeApprove}
                onExecute={handleNodeExecute}
              />
            ))
          ) : (
            <p className="empty">先拆解需求并创建工程。</p>
          )}
        </div>

        <div>
          <div className="section-title">
            <h2>工程总览</h2>
            <button onClick={() => (detail ? refreshProject(detail.project.id) : undefined)} disabled={!detail}>
              刷新
            </button>
          </div>
          {detail ? (
            <>
              <div className="project-meta">
                <span>状态: {detail.project.status}</span>
                <span>仓库: {detail.project.gitRepoPath ?? "未初始化"}</span>
              </div>
              <table className="table">
                <thead>
                  <tr>
                    <th>标题</th>
                    <th>状态</th>
                    <th>Provider</th>
                    <th>Session</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((node: TaskNode) => {
                    const session = detail.sessions.find((entry) => entry.taskNodeId === node.id && entry.provider === node.provider);
                    return (
                      <tr key={node.id} className={selectedNodeId === node.id ? "table__row--selected" : ""}>
                        <td>{node.title}</td>
                        <td>{node.status}</td>
                        <td>{node.provider}</td>
                        <td>{session?.status ?? "-"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </>
          ) : (
            <p className="empty">尚未创建工程。</p>
          )}
        </div>
      </section>

      <section className="panel session-layout">
        <div>
          <div className="section-title">
            <h2>任务会话</h2>
            <span>{selectedNode?.title ?? "未选择节点"}</span>
          </div>
          {selectedNode ? (
            <>
              <div className="session-summary">
                <span>Provider: {selectedNode.provider}</span>
                <span>Node Status: {selectedNode.status}</span>
                <span>Session: {selectedSession?.status ?? "未初始化"}</span>
              </div>
              {selectedSession ? (
                <div className="session-controls">
                  <label>
                    Mode
                    <select value={selectedSession.currentModeId ?? ""} onChange={(event) => void handleModeChange(event.target.value)}>
                      {selectedSession.availableModes.map((mode) => (
                        <option key={mode.id} value={mode.id}>
                          {mode.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Model
                    <select value={selectedSession.currentModelId ?? ""} onChange={(event) => void handleModelChange(event.target.value)}>
                      {selectedSession.availableModels.map((model) => (
                        <option key={model.modelId} value={model.modelId}>
                          {model.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              ) : (
                <button onClick={handleInitSession}>初始化会话</button>
              )}
              <div className="chat-box">
                <textarea
                  value={chatMessage}
                  onChange={(event) => setChatMessage(event.target.value)}
                  rows={4}
                  placeholder="继续和当前任务节点的 Codex / Claude session 交互"
                />
                <div className="inline-actions">
                  <button onClick={handleChat} disabled={!selectedSession && !selectedNode}>
                    发送追问
                  </button>
                </div>
              </div>
            </>
          ) : (
            <p className="empty">从左侧选择一个任务节点。</p>
          )}
        </div>

        <div>
          <div className="section-title">
            <h2>时间线</h2>
            <span>{selectedEvents.length} events</span>
          </div>
          <div className="timeline">
            {selectedEvents.length > 0 ? selectedEvents.map((event) => <EventCard key={event.id} event={event} />) : <p className="empty">当前节点暂无事件。</p>}
          </div>
        </div>
      </section>

      <section className="panel">
        <div className="section-title">
          <h2>原始事件调试</h2>
          <span>{detail?.runs[0]?.status ?? "idle"}</span>
        </div>
        <div className="console">
          {(detail?.runEvents ?? []).map((event) => (
            <pre key={event.id}>{JSON.stringify(event, null, 2)}</pre>
          ))}
        </div>
      </section>
    </main>
  );
};
