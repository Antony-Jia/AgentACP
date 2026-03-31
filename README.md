# AgentACP

本仓库实现了一个最小可用的 AgentACP 管理平台 MVP：

- React Web 管理台，录入需求并生成任务树
- TypeScript Fastify 后端，负责 SQLite 存储、git 工程初始化、SSE 推送
- LangChain.js + DeepAgents.js 规划层
- ACP Client 通过子进程托管 `codex-acp` / `claude-agent-acp`
- 串行的 `Plan -> Approve -> Execute` 执行流

## 目录

- `apps/server`: Fastify API、SQLite、ACP orchestration
- `apps/web`: React + Vite 管理台
- `packages/shared`: 共享 schema 与类型

## 本地启动

```bash
npm install
npm run dev
```

默认地址：

- Web: [http://localhost:5173](http://localhost:5173)
- API: [http://localhost:3000](http://localhost:3000)

## 环境变量

- `OPENAI_API_KEY`: 启用 LangChain / DeepAgents 真实规划模型；未设置时使用本地 fallback 拆解
- `OPENAI_MODEL`: 规划模型，默认 `gpt-4.1`
- `ANTHROPIC_API_KEY`: 传递给 `claude-agent-acp`
- `CODEX_ACP_COMMAND` / `CODEX_ACP_ARGS`: Codex ACP adapter 启动命令
- `CLAUDE_ACP_COMMAND` / `CLAUDE_ACP_ARGS`: Claude ACP adapter 启动命令
- `DATA_DIR`, `DATABASE_PATH`, `WORKSPACE_ROOT`: 数据库与工程目录

## 关键 API

- `POST /api/requirements/decompose`
- `POST /api/projects`
- `GET /api/projects/:id`
- `POST /api/projects/:id/repo-init`
- `PATCH /api/task-nodes/:id`
- `POST /api/task-nodes/:id/decompose`
- `POST /api/task-nodes/:id/plan`
- `POST /api/task-nodes/:id/approve-plan`
- `POST /api/task-nodes/:id/execute`
- `POST /api/runs/:id/cancel`
- `GET /api/projects/:id/events`

## 测试

```bash
npm test
```

测试内置了一个 mock ACP adapter，覆盖：

- fallback 需求拆解
- 项目创建
- `git init`
- 节点 Plan
- 节点 Approve
- 节点 Execute

## Docker

```bash
docker compose up --build
```

容器镜像默认会：

- 构建前端并由后端静态托管
- 将数据库写入 `/data`
- 将实际工程工作目录挂载到 `/workspace`

如需真实执行 Codex / Claude，请保证容器内可用对应 adapter 和认证环境。
