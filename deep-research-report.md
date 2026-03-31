# Agent Client Protocol 深度研究与对 Codex 与 Claude Code 的集成指南

## 执行摘要

Agent Client Protocol（ACP）是一套面向“代码编辑器/IDE ↔ 编码智能体”的开放通信标准，目标是把“智能体的能力端（Agent）”与“用户环境与界面（Client）”解耦，使编辑器不再需要为每个智能体单独做定制集成，智能体也不必为每个编辑器实现专有接口。ACP 官方文档强调互操作性缺失带来的三类直接成本：集成开销、兼容性受限与开发者锁定，而 ACP 通过标准化协议来消解这种耦合关系。citeturn5view3

ACP 以 JSON-RPC 2.0 为基础，通信由“方法（request/response）”与“通知（notification）”构成，并定义了从初始化（版本与能力协商、可选认证）到会话创建/恢复，再到“提示回合（prompt turn）”的完整生命周期；回合中智能体可以流式发送进度更新、工具调用状态与差异（diff）等对 IDE 友好的结构化信息。citeturn5view1turn2search4turn4search1

在“用 ACP 控制 OpenAI Codex / Anthropic Claude Code”这一问题上，现实落地通常采取“ACP 适配器（adapter/proxy）”路线：在 ACP 客户端（如 IDE）与原生智能体（Codex CLI、Claude Code/Claude Agent SDK）之间加一层翻译进程，把 ACP 的会话/消息/权限/文件与终端能力映射为底层智能体的工具循环与模型 API 调用。该路线在 Zed 与 JetBrains 等生态中已经出现可复用实现：Codex 侧常见的是 `codex-acp`（围绕 Codex CLI 的 ACP 适配器），Claude 侧常见的是 `claude-agent-acp`（围绕 Claude Agent SDK/Claude Code 的 ACP 适配器）。citeturn7view0turn9view0turn9view1turn8search27

下文将：用官方与一手来源解释 ACP 的协议要点（消息、角色、能力、传输与安全模型），并分别给出面向 Codex 与 Claude Code 的集成模式、映射规则、Mermaid 时序图、端到端示例（包含请求/响应 payload、HTTP 头与错误处理），最后以表格对比两条路线的兼容性与工程化注意事项（延迟、成本、扩展与安全）。citeturn5view3turn13view1turn17view0turn11view1

```text
关键链接（官方/一手优先）
- ACP 入门（Introduction）：https://agentclientprotocol.com/get-started/introduction
- ACP 协议概览（Overview）：https://agentclientprotocol.com/protocol/overview
- ACP 初始化（Initialization）：https://agentclientprotocol.com/protocol/initialization
- ACP Prompt Turn：https://agentclientprotocol.com/protocol/prompt-turn
- ACP Tool Calls：https://agentclientprotocol.com/protocol/tool-calls
- ACP Transports：https://agentclientprotocol.com/protocol/transports
- OpenAI Codex 认证：https://developers.openai.com/codex/auth/
- OpenAI Responses API（Create）：https://developers.openai.com/api/reference/resources/responses/methods/create/
- OpenAI API 认证概览：https://developers.openai.com/api/reference/overview/
- OpenAI API Rate limits：https://developers.openai.com/api/docs/guides/rate-limits/
- Claude Code 安全（中文亦可切换）：https://code.claude.com/docs/en/security ；https://code.claude.com/docs/zh-CN/overview
- Claude Code 认证：https://code.claude.com/docs/en/authentication
- Anthropic Messages API（Create）：https://platform.claude.com/docs/en/api/messages/create
- Anthropic API Rate limits：https://platform.claude.com/docs/en/api/rate-limits
- Zed 外部智能体（ACP 集成说明）：https://zed.dev/docs/ai/external-agents
- codex-acp（Zed Industries）：https://github.com/zed-industries/codex-acp
- claude-agent-acp（Zed Industries）：https://github.com/zed-industries/claude-agent-acp
```

## ACP 背景与设计目标

ACP 的核心问题定义来自官方 Introduction：**“AI coding agents and editors are tightly coupled but interoperability isn’t the default.”**（智能体与编辑器强耦合，互操作性并非默认）。citeturn5view3 该页面把问题拆解为：每增加一个“编辑器 × 智能体”组合都要重复集成工作、智能体只能覆盖少数编辑器、用户选型常被界面与生态绑定。citeturn5view3

ACP 的解决方式是“协议化解耦”，并明确类比 Language Server Protocol（LSP）：只要智能体实现一次 ACP，即可在任意 ACP 兼容编辑器中运行；编辑器只要实现 ACP，就能接入 ACP 生态中的智能体。citeturn5view3turn19search1 JetBrains 的中文帮助文档也沿用这一叙事：AI Assistant 支持 ACP，因而可以连接外部 AI 代理并在 AI Chat 中使用，“无需进行自定义集成”。citeturn19search1

ACP 还强调其适用场景既包括本地也包括远程：本地智能体作为编辑器子进程，通过 stdio 上的 JSON-RPC 通信；远程智能体可通过 HTTP 或 WebSocket，但官方同时提醒“对远程智能体的完整支持仍在推进”。citeturn5view3turn5view0 这对工程架构的直接含义是：**今天**主流落地仍以“本地/同机适配器+stdio”为主，而“远程/云端 ACP agent”需要额外的传输、安全与能力约束设计。citeturn5view0turn0search8

## 协议关键概念与安全模型

### 消息与角色：JSON-RPC 方法、通知与“Client/Agent 分工”

ACP 协议概览将消息分为两类：方法（methods）是带 `id` 的 request/response；通知（notifications）不期望响应。citeturn5view1 ACP 还给出了一条典型消息流：`initialize`（建立连接与能力协商）→（如需要）`authenticate` → `session/new` 或 `session/load` → `session/prompt`（提示回合）→ 中途 `session/update` 通知流式更新→ 最终以 stop reason 结束回合。citeturn5view1turn2search4

在“角色（roles）”层面，ACP 的“角色”首先是**协议参与方角色**：Client（通常是 IDE/编辑器 UI）与 Agent（编码智能体）。官方明确：Agents 往往作为 Client 的子进程运行；Clients 管理环境、用户交互与资源访问控制。citeturn5view1turn5view3 这也是 ACP 与“纯模型 API”最大的结构差异：在 ACP 里，工具执行与资源权限天然偏向 Client 端可控，而不是让模型直接对本机做任意 I/O。citeturn2search1turn18search0

其次，ACP 在会话回放与流式输出里也有“内容来源角色”区分，例如 `session/update` 中既可出现 `user_message_chunk` 也可出现 `agent_message_chunk`。citeturn4search2turn4search4 这让 IDE 能把交互渲染为更清晰的对话/日志/工具面板，而不是只拿到一段最终文本。citeturn2search4turn2search1

### 能力（Capabilities）：协商、可选特性与兼容性策略

ACP 初始化阶段要求 Client 调用 `initialize`，携带其支持的“协议主版本号”和能力集合（capabilities），并建议附带 clientInfo（名称/版本）。citeturn1search2turn18search4 Agent 需在响应中回传所选协议版本、agentCapabilities 与可用 authMethods。citeturn1search2turn3search0

ACP 的兼容性策略是“能力缺省为不支持”：Initialize 文档写明能力全部可选，且“未出现的能力 MUST 视为 UNSUPPORTED”。citeturn18search4 这使得协议可以通过新增能力而不破坏旧实现（非 breaking change）。citeturn1search2turn18search4

与“控制 Codex/Claude Code”最相关的能力通常包括：

- `fs.readTextFile / fs.writeTextFile`：允许 Agent 通过协议向 Client 请求文件读写（尤其用于读取“未保存编辑”这类只存在于编辑器缓冲区的内容）。citeturn18search4turn1search0  
- `terminal`：允许 Agent 通过 `terminal/*` 方法让 Client 启动并管理命令执行。citeturn2search3turn18search4  
- `promptCapabilities`：决定 `session/prompt` 是否允许 image/audio/embedded resource 等更丰富的输入类型。citeturn18search4turn4search1  
- `mcp` 能力：Agent 是否支持让 MCP server 通过 HTTP 或 SSE 连接（stdio 是必须）。citeturn1search2turn18search0

### 传输（Transports）：stdio 规范细节与远程传输现状

ACP 的 Transports 页面把 stdio 传输规范写得非常“可实现”：Agent 从 stdin 读 JSON-RPC 消息，从 stdout 写消息；消息以换行 `\n` 分隔，且消息体 **MUST NOT** 包含内嵌换行；Agent 可将日志输出到 stderr；双方 stdout/stdin **MUST NOT** 混入非 ACP 消息。citeturn5view0

同时，官方将“Streamable HTTP”标注为“讨论中、草案推进”，并允许实现自定义传输：ACP 为传输无关协议，只要能双向交换 JSON-RPC 消息即可，但自定义传输必须保持 ACP 的消息格式与生命周期要求并记录连接方式。citeturn5view0 这意味着：**如果你要把 Codex/Claude Code 放到远程容器中再用 ACP 控制**，今天通常需要你自己实现/选择一套网络层封装（例如 WebSocket、HTTP+SSE 的组合或专用网关），并在认证、重放与权限上额外下功夫。citeturn5view3turn0search8

### 安全模型：认证握手、最小权限、回合内权限请求与边界约束

ACP 的“安全”并不是单一机制，而是由多层组合构成：

1) **认证握手与错误码**：ACP schema 给出 ACP 预留错误码区间，并包含 `-32000`（Authentication required）。citeturn1search0turn18search3 当 Agent 需要认证时，Client 应在初始化后调用 `authenticate`，其 `methodId` 必须来自 initialize 响应中 agent 公布的 authMethods。citeturn3search0turn1search2 ACP 的 RFD 也指出现实存在多种登录方式（环境变量 API key、`<agent> login`、OAuth 等），协议正在增强对 auth method 的描述能力，以便 Client 提供更合适的 UI。citeturn2search0turn3search1

2) **“请求权限再行动”是协议一等公民**：Tool Calls 文档明确：Agent 可在执行工具调用前通过 `session/request_permission` 请求用户授权，Client 返回 allow/reject（一次或永久）或 cancelled。citeturn2search1 这为“控制 CLI 级智能体”提供了一个统一的、人机共治的闸门：即便底层工具链不同（Codex CLI vs Claude Code），通过适配器都可以收敛到 ACP 的 permission UX。citeturn2search1turn7view0turn11view1

3) **文件系统边界与绝对路径约束**：Session Setup 文档要求 `cwd` 必须为绝对路径，并“SHOULD serve as a boundary for tool operations on the file system”。citeturn18search0turn4search2 这为客户端实现“只在项目根目录内可写”等策略提供了协议级锚点（虽然是否强制仍取决于实现）。citeturn18search0turn11view1

4) **取消语义与失败闭合**：Prompt Turn 文档对取消（`session/cancel`）做了细致规定：Client 发送 cancel 后应把未完成 tool call 标记为 cancelled，并对所有 pending permission request 以 cancelled outcome 回复；Agent 必须尽量停止模型请求/工具执行，并最终以 `cancelled` stop reason 正常结束，而不是抛给用户一个“未知错误”。citeturn2search4 这对生产稳定性与防止“取消导致状态不一致”非常关键。citeturn2search4turn2search8

5) **扩展机制的安全含义**：ACP 允许通过 `_meta` 附加数据、通过 `_` 前缀定义自定义方法/通知并在 initialize 中公告自定义能力。citeturn18search1turn18search3 这让你能在不破坏兼容性的情况下扩展协议，但也意味着：Client 必须对未知扩展“默认忽略/拒绝”，并在 UI 上把扩展能力与权限策略耦合，避免扩展通道绕过既有安全闸门。citeturn18search1turn2search1

## 通过 ACP 控制 OpenAI Codex 的集成设计

### Codex 的“可控面”与官方接口：Codex 产品、CLI、认证、沙箱与 API

Codex（尤其是 Codex CLI）是面向本地开发环境的“编码智能体”，官方描述其可在选定目录中读取、修改并运行代码；首次运行会提示通过 ChatGPT 账号或 API key 登录。citeturn16search3turn16search0 Codex 认证文档进一步区分了两条路径：ChatGPT 登录（订阅/工作区策略）与 API key 登录（按 OpenAI Platform 计费、遵循 API 组织的数据设置），并明确 Codex cloud 需要 ChatGPT 登录，而 CLI/IDE extension 支持两者。citeturn16search0 Codex CLI 还提供 `codex login --with-api-key` 等命令与 device code 登录方式，便于自动化与受限环境。citeturn16search1turn16search2

在“权限与沙箱”方面，Codex 官方将安全控制拆成两层并给出定义：**Sandbox mode** 规定技术边界（可写范围、网络可达性等），**Approval policy** 规定何时必须停下来请求用户批准；默认网络关闭，本地运行依赖 OS 强制沙箱 + 审批策略协作。citeturn13view4turn13view5 Sandboxing 文档还强调沙箱作用于“spawned commands”，因此像 `git`、测试命令、包管理器等都继承同一边界。citeturn13view5

在模型与 API 层面，`GPT-5-Codex`（以及同族 Codex 模型）官方标注为“适合 agentic coding”，并说明它只在 Responses API 提供（`v1/responses`），且定价按 token 计费；页面同时列出上下文窗口与输出上限等能力参数。citeturn13view3 OpenAI API 总览指出 API key 以 HTTP Bearer 方式提供，并支持可选的组织/项目头（OpenAI-Organization、OpenAI-Project）用于多组织/多项目场景。citeturn15search0

### ACP ↔ Codex 的两种主流集成路径

路径 A（生态现成）：**ACP 客户端 → codex-acp（ACP 适配器）→ Codex CLI → OpenAI API**  
`zed-industries/codex-acp` README 明确其定位为“ACP adapter around the Codex CLI”，并列出它把 Codex CLI 能力转成 ACP 体验所支持的特性（上下文 @mention、图片、工具调用与权限请求、diff 审阅、slash commands、Client MCP servers，以及多种 auth method：ChatGPT subscription、CODEX_API_KEY、OPENAI_API_KEY）。citeturn7view0 Zed 的 Codex CLI ACP 页面也把操作步骤归纳为：安装 adapter、配置 OpenAI 凭据、在编辑器里打开 agent 面板并选择 Codex。citeturn7view1

路径 B（你自建）：**自己实现 ACP Agent（用 ACP SDK）→ 调用 OpenAI Responses API（gpt-5-codex / gpt-5.4 等）→ 把流式事件映射为 ACP `session/update`**  
这种方式绕开了 Codex CLI 的 TUI/本地工具链，把“模型调用与工具循环”放在你实现的 ACP agent 内部：`session/prompt` 触发一次或多次 `/v1/responses` 调用；模型输出的“文本增量、工具调用、拒绝/结束原因”等映射为 ACP 的 message chunk/tool_call 更新；实际文件与终端执行则通过 ACP 的 `fs/*`、`terminal/*` 方法委托给 Client，从而自然获得“读未保存缓冲区 + 在 IDE 授权体系内执行”的能力。citeturn2search4turn2search3turn18search4turn21search3

> 何时选哪条？  
> 如果你想“尽快在任意 ACP IDE 里用上 Codex 的完整 CLI 体验（含原生命令、工作流）”，选路径 A。citeturn7view0turn16search3  
> 如果你更看重“把工具执行权收回到 IDE/平台侧（通过 ACP fs/terminal）、统一审计与最小权限”，并愿意自己写适配器与工具循环，选路径 B。citeturn2search1turn18search0turn13view1

### 映射设计：ACP Prompt Turn → OpenAI Responses API

**输入映射（ACP → Responses）**  
- ACP 的 `session/prompt.params.prompt` 是 ContentBlock 数组（text/image/resource 等）。citeturn2search2turn4search1  
- OpenAI Responses 的 `input` 支持 message input item，并有 `role: user/system/developer`；官方说明 developer/system 的指令优先于 user。citeturn21search3turn21search0  
- 实务上，适配器通常把“IDE/组织策略（如：只在 cwd 内写、必须走 diff、工具白名单、禁止网络）”编码为 system/developer message，把用户自然语言任务作为 user message；并把 ACP embedded resources（文件片段、诊断信息）转为 input content item（如 input_text 或 file 引用等，取决于你是否把文件上传到 OpenAI Files/Skills 体系）。citeturn21search3turn18search0turn12search8turn12search6

**输出映射（Responses Streaming → ACP `session/update`）**  
- OpenAI Streaming 指南称 Responses API 使用“semantic events”，每个 event 有预定义 schema，并提供 event types 列表供监听。citeturn15search2turn15search6  
- 适配器可将“文本 delta”映射为 ACP `session/update` 的 `agent_message_chunk`（ContentBlock::Text），将“工具调用开始/更新/完成”映射为 ACP 的 `tool_call` / `tool_call_update`，最后在 `session/prompt` 响应里返回 stopReason（如 end_turn/cancelled/refusal/max_tokens 等）。citeturn2search4turn2search1turn15search2

### 端到端示例：Codex（通过自建 ACP Agent + OpenAI API）

下面示例展示**路径 B**的一种可实现形态：你实现一个“ACP agent 进程”，由 IDE 启动；该 agent 通过 OpenAI Responses API 调用 `gpt-5-codex`，并把结果流式回传给 IDE。关键点是：**文件读写与命令执行不在 agent 内直接做，而是走 ACP 的 Client 能力并经由 `session/request_permission` 获得授权**。citeturn2search1turn18search4turn13view4

#### 时序图（Mermaid）

```mermaid
sequenceDiagram
    autonumber
    participant IDE as ACP Client (IDE)
    participant A as ACP Agent (Your Adapter)
    participant OAI as OpenAI Responses API
    participant FS as IDE FS/Terminal

    IDE->>A: initialize(protocolVersion, clientCapabilities)
    A-->>IDE: result(protocolVersion, agentCapabilities, authMethods)

    IDE->>A: session/new(cwd, mcpServers[])
    A-->>IDE: result(sessionId)

    IDE->>A: session/prompt(sessionId, prompt[ContentBlock])
    A->>OAI: POST /v1/responses (model=gpt-5-codex, input=[developer/system + user])
    OAI-->>A: SSE stream events (text/tool calls/stop)

    A-->>IDE: session/update(agent_message_chunk ...)
    A-->>IDE: session/update(tool_call ...)

    A->>IDE: session/request_permission(toolCallId, options)
    IDE-->>A: result(outcome=allow_once)

    A->>FS: fs/read_text_file / terminal/create ... (via ACP methods)
    FS-->>A: file content / terminal output

    A->>OAI: POST /v1/responses (continue with tool results)
    OAI-->>A: SSE stream events
    A-->>IDE: session/update(tool_call_update completed ...)
    A-->>IDE: session/update(agent_message_chunk ...)
    A-->>IDE: session/prompt result(stopReason=end_turn)
```

#### ACP 消息样例（握手 + 发送 prompt）

> 引用（官方示例）：initialize 请求/响应示例来自 ACP Initialization。citeturn1search2  
> 引用（官方说明）：ACP 采用 JSON-RPC 2.0 methods/notifications。citeturn5view1

```json
// 1) IDE -> Agent: initialize
{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{"fs":{"readTextFile":true,"writeTextFile":true},"terminal":true},"clientInfo":{"name":"my-ide","title":"My IDE","version":"0.1.0"}}}
```

```json
// 2) Agent -> IDE: initialize result（示例化）
{"jsonrpc":"2.0","id":0,"result":{"protocolVersion":1,"agentCapabilities":{"loadSession":false,"promptCapabilities":{"image":true,"audio":false,"embeddedContext":true},"mcp":{"http":true,"sse":false}},"agentInfo":{"name":"my-codex-adapter","title":"Codex Adapter","version":"0.1.0"},"authMethods":[]}}
```

```json
// 3) IDE -> Agent: session/new（官方字段：cwd 必须是绝对路径；可带 mcpServers）
// 注：session/new schema 与 cwd 约束见 Session Setup。citeturn4search2turn18search0
{"jsonrpc":"2.0","id":1,"method":"session/new","params":{"cwd":"/home/user/project","mcpServers":[]}}
```

```json
// 4) IDE -> Agent: session/prompt（prompt 为 ContentBlocks）
// ContentBlock 结构见 Content。citeturn5view2
{"jsonrpc":"2.0","id":2,"method":"session/prompt","params":{"sessionId":"sess_abc123def456","prompt":[{"type":"text","text":"请在不破坏现有行为的前提下，修复 auth.py 的空指针问题，并运行测试。"}]}}
```

#### OpenAI Responses API 请求样例（HTTP 头 + body）

> 引用（官方认证）：OpenAI API 使用 `Authorization: Bearer $OPENAI_API_KEY`，可选 OpenAI-Organization/OpenAI-Project。citeturn15search0  
> 引用（角色优先级）：developer/system 指令优先于 user。citeturn21search3turn21search0

```bash
curl -L 'https://api.openai.com/v1/responses' \
  -H "Authorization: Bearer $OPENAI_API_KEY" \
  -H "Content-Type: application/json" \
  -H "OpenAI-Project: $PROJECT_ID" \
  -d '{
    "model": "gpt-5-codex",
    "stream": true,
    "input": [
      {
        "type": "message",
        "role": "developer",
        "content": "你是IDE内的编码智能体。必须：1) 任何写文件/执行命令前都通过ACP请求权限；2) 只在cwd内写；3) 禁止网络。"
      },
      {
        "type": "message",
        "role": "user",
        "content": "修复 auth.py 的空指针问题，并运行测试。"
      }
    ]
  }'
```

#### 错误处理要点（OpenAI API 侧）与 ACP 回传策略

- OpenAI 的 Rate limits 文档说明限流维度包括 RPM/RPD/TPM/TPD/IPM，且限额在组织（organization）与项目层级生效，并随模型而变；命中限流会返回 429。citeturn13view1turn15search5  
- 实现建议：当你在适配器里收到 OpenAI 的 429 或网络/5xx 错误，可采用指数退避重试；这也是 OpenAI 官方 SDK 默认重试覆盖的错误集合（连接错误、408、409、429、>=500）。citeturn15search12  
- 若重试后仍失败：把错误包装为 ACP `session/update` 的可读提示 + `session/prompt` 返回 stopReason=refusal 或（实现自定义 stopReason 时）返回 error，并在 UI 侧给出“可重试/降载/缩短上下文”的建议。ACP 的 JSON-RPC error & error codes 在 schema 中定义。citeturn18search3turn2search4

## 通过 ACP 控制 Anthropic Claude Code 的集成设计

### Claude Code 的“可控面”：CLI、权限架构、扩展与官方 API/SDK

Claude Code 是面向开发工作流的“代理式编码工具”，官方中文概述页强调它可读取代码库、编辑文件、运行命令，并能在终端、IDE、桌面应用和浏览器中使用。citeturn19search2 在安全架构层面，Claude Code Security 文档给出核心设计：**默认严格只读权限**；需要编辑文件、运行命令等操作时会请求显式授权；并提供 sandboxed bash、写入范围限制、命令 allowlist、以及对 prompt injection 的多项缓解（例如对 `curl/wget` 默认阻断、web fetch 隔离上下文窗口、首次代码库/新 MCP server 的信任验证等）。citeturn11view1

在扩展性方面，Claude Code 将“skills”作为能力扩展单元：创建 `SKILL.md` 后 Claude 会把其加入工具箱，并可通过 `/skill-name` 直接调用；并声明 skills 遵循 Agent Skills 开放标准，Claude Code 在此基础上扩展了调用控制、子代理执行与动态上下文注入等能力。citeturn17view3 Claude Code 还提供 hooks（可在生命周期事件点触发 shell/HTTP/LLM prompt），并支持 MCP 连接到外部工具与数据源，同时在 MCP 文档中明确提示“第三方 MCP server 需自担风险，尤其是会抓取不可信内容者会带来 prompt injection 风险”。citeturn17view2turn17view4

在 API 与 SDK 层面，Anthropic 的平台文档将 Claude API 与 Agent SDK 分层：Claude API 是“你自己构造每一回合并写 tool loop”；Agent SDK 则是“Claude Code as a library”，提供与 Claude Code 同等的工具、agent loop 与上下文管理（Python/TypeScript），并给出流式 `query()` 示例。citeturn8search1turn9view2 Agent SDK 文档还明确限制：除非得到批准，第三方开发者不允许在其产品中提供 claude.ai 登录或 rate limits，应使用 API key 认证方式。citeturn9view2

Claude Code 的认证文档说明其支持多种登录方式：个人可通过 claude.ai 账号在首次启动时通过浏览器登录；组织可用 Teams/Enterprise、Console，或通过云厂商（Bedrock/Vertex/Microsoft Foundry）环境变量方式登录（无需浏览器）；并提供 `/logout` 重新认证。citeturn11view0 它还描述了凭据管理：macOS 存 Keychain；支持 `apiKeyHelper` 脚本返回 API key；默认 5 分钟或遇到 401 时刷新。citeturn11view0

### ACP ↔ Claude Code：适配器路线与 Zed/ACP 生态的现成实现

Zed 的 External Agents 文档指出：Zed 通过 ACP 支持多种外部智能体；在 Claude 侧，“Zed runs the Claude Agent SDK, which runs Claude Code under the hood, and communicates to it over ACP, through a dedicated adapter”。citeturn9view1 对应实现之一是 `zed-industries/claude-agent-acp`，其 README 给出使用方式：安装后以 `ANTHROPIC_API_KEY=... claude-agent-acp` 形式作为 ACP agent 运行，并提供预构建单文件可执行版本。citeturn9view0

因此在“用 ACP 控制 Claude Code”时，最可复用的工程形态通常是：**ACP Client（IDE）→ claude-agent-acp（ACP adapter）→ Claude Agent SDK（工具循环）→ Claude API**。citeturn9view1turn9view2turn14search1

### 映射设计：ACP Prompt Turn → Claude Agent SDK / Messages API

**输入映射（ACP → Claude）**  
- Claude Messages API 要求 `messages` 为 `{role, content}` 数组，并说明模型训练于 user/assistant 交替回合；同角色连续会合并。citeturn14search1  
- Claude Code/Agent SDK 的“项目记忆/指令”体系（如 `CLAUDE.md`）通常可视为 ACP 侧“developer/system”信息源，但由于 Claude Messages API 只有 user/assistant（另有 system 字段/机制在不同文档中体现），适配器通常把这些指令并入“首条 user message 的前置段落”或使用 Agent SDK 的配置项（例如 allowed_tools、系统提示文件等）。citeturn9view1turn19search17turn9view2

**输出映射（Claude Streaming SSE → ACP `session/update`）**  
- Anthropic Streaming 文档给出 SSE 事件示例：`content_block_delta` 携带 text_delta；随后 `message_delta` 给出 stop_reason 与 usage；最后 `message_stop` 结束。citeturn14search13  
- 适配器可将 `content_block_delta.text_delta` 映射为 `agent_message_chunk`；将工具调用相关事件映射为 `tool_call`/`tool_call_update`；将 stop_reason 映射为 ACP stopReason（end_turn/max_tokens/refusal/cancelled 等）。citeturn14search13turn2search4

**工具调用与权限映射（Claude Code/SDK → ACP permission）**  
Claude Code 的安全文档强调其“permission-based architecture”，默认只读，执行 bash/写文件需显式批准；这与 ACP 的 `session/request_permission` 机制可以形成一一对应：适配器把 Claude 的“权限对话/工具请求”转成 ACP permission request，让 IDE 统一呈现与审计。citeturn11view1turn2search1

### 端到端示例：Claude Code（通过 ACP adapter + Claude API Streaming）

下面示例展示“IDE 通过 ACP 控制 Claude Code/Agent SDK”，并用 Anthropic 官方流式请求样例来落到“HTTP 头、payload 与错误处理”。（即便你实际使用 Agent SDK 而不是直接发 HTTP，SDK 文档也说明其自动管理 `x-api-key`、`anthropic-version` 等头并提供 streaming 支持。）citeturn14search7turn9view2

#### 时序图（Mermaid）

```mermaid
sequenceDiagram
    autonumber
    participant IDE as ACP Client (IDE)
    participant AD as ACP Adapter (claude-agent-acp)
    participant SDK as Claude Agent SDK / Claude Code
    participant API as Anthropic Messages API
    participant FS as IDE FS/Terminal (optional)

    IDE->>AD: initialize + capabilities
    AD-->>IDE: initialize result + agentCapabilities

    IDE->>AD: session/new(cwd, mcpServers[])
    AD-->>IDE: sessionId

    IDE->>AD: session/prompt(prompt blocks)
    AD->>SDK: query(prompt, allowed_tools=...)
    SDK->>API: POST /v1/messages (stream=true)
    API-->>SDK: SSE events (content_block_delta, message_delta,...)

    SDK-->>AD: streamed text/tool events
    AD-->>IDE: session/update(agent_message_chunk ...)
    AD-->>IDE: session/update(tool_call ...)

    AD->>IDE: session/request_permission(...)
    IDE-->>AD: allow_once / reject_once

    alt need IDE-managed file reads
        AD->>FS: fs/read_text_file
        FS-->>AD: content (incl unsaved buffer)
    end

    AD-->>IDE: session/prompt result(stopReason=end_turn)
```

#### Anthropic Messages API（流式）请求/响应样例（官方形式）

> 引用（官方示例）：Streaming 文档给出 curl 示例，包含 `anthropic-version`、`content-type`、`x-api-key` 头与 `stream: true`。citeturn14search13

```bash
curl https://api.anthropic.com/v1/messages \
  --header "anthropic-version: 2023-06-01" \
  --header "content-type: application/json" \
  --header "x-api-key: $ANTHROPIC_API_KEY" \
  --data '{
    "model": "claude-opus-4-6",
    "messages": [{"role": "user", "content": "请修复 auth.py 的 bug，并解释你将运行哪些测试。"}],
    "max_tokens": 1024,
    "stream": true
  }'
```

响应事件流（节选）：

```text
event: content_block_delta
data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"..."}}

event: message_delta
data: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":15}}

event: message_stop
data: {"type":"message_stop"}
```

#### 错误处理与重试（Anthropic API 侧）与 ACP 回传策略

Anthropic Errors 文档列出 HTTP 错误语义：400 invalid_request_error、401 authentication_error、403 permission_error、404 not_found_error 等。citeturn14search2 Anthropic SDK 文档（以 Python/TS 为例）说明：非成功状态会抛出 APIError 子类，并包含 RateLimitError；并展示对连接错误与限流错误的处理方式。citeturn14search5turn14search6

Anthropic Rate limits 文档还解释其限流由“Spend limits（月度）+ Rate limits（时间窗口）”构成，且在组织层级执行；并强调 token bucket 算法与“短时突发可能触发限流”。citeturn17view0 适配器处理建议：

- 401/403：在 ACP 侧返回“需要重新认证/无权限”的可读输出，并触发 IDE UI 提示用户更新 key 或切换 workspace/账号（Claude Code 本身支持 `/logout` 重登）。citeturn11view0turn14search2  
- 429：使用指数退避与“缩短上下文/减少并发/降低 max_tokens”策略；必要时把错误映射为 ACP 的 `session/update` 进度提示 + `session/prompt` stopReason=cancelled 或 end_turn 并提示可重试。citeturn17view0turn14search5turn2search4  

## 对比、局限与原型落地建议

### 安全、权限、沙箱与 prompt injection 缓解：ACP × Codex × Claude Code 的“可组合防线”

**ACP 层（协议级）**：`session/request_permission` 提供统一的“人类批准闸门”，并可由 Client 依据用户设置自动 allow/reject；`cwd` 作为文件系统上下文边界；取消语义要求 Agent 以 stopReason=cancelled 正常结束，避免错误泄漏与 UI 混乱。citeturn2search1turn18search0turn2search4

**Codex 层（产品级）**：Codex 官方把“sandbox 边界（技术强制）+ approval policy（何时询问）”作为核心安全控制，并默认关闭网络访问；在企业场景中甚至强调 Codex cloud 默认运行时无互联网访问，以降低 prompt injection 等风险。citeturn13view4turn12search9 OpenAI 也在更广义的 agent 安全指南与研究文章中讨论 prompt injection 的风险与缓解方向（限制高风险行动、保护敏感数据等）。citeturn12search10turn12search2

**Claude Code 层（产品级）**：Claude Code 安全文档同样以“permission-based architecture”为中心：默认只读、bash 执行需批准、可启用 sandboxed bash、写入限制在启动目录及子目录；并列出 prompt injection 防护（命令黑名单、web fetch 隔离上下文、对网络请求默认需批准、首次信任验证等）。citeturn11view1 Claude Code 的 MCP 文档进一步提醒第三方 MCP servers 的 prompt injection 风险及“信任服务器”的重要性。citeturn17view4

**关键工程结论**：当你用 ACP 适配器串联“IDE ↔ CLI 智能体”时，最佳实践是让 ACP 的 permission UX 与底层产品的 sandbox/approval 形成联动：  
- 低风险动作：依赖底层沙箱自动放行，减少 prompt fatigue；citeturn13view5turn11view1  
- 高风险动作（网络、跨目录写、执行危险命令、调用高权限 MCP 工具）：在 ACP 层强制二次确认，并对规则不匹配采取 fail-closed（默认需人工批准）。citeturn11view1turn12search6turn2search1

### 兼容性、限制与运维考量：延迟、成本、扩展与规模化

- **远程 ACP 仍在演进**：ACP 官方承认远程 agent 的完整支持在推进中，Transports 中的 Streamable HTTP 仍为草案；因此将 Codex/Claude Code 放到远程运行时，往往要自建网络传输与认证层，并要处理 IDE 与远程执行环境之间的“文件/终端能力鸿沟”。citeturn5view3turn5view0  
- **API 侧节流与突发**：OpenAI 以 RPM/TPM 等多维度限流，并在组织/项目层级生效；Anthropic 以组织层级的 spend + rate limit 控制并使用 token bucket，突发可能触发限流。并发会话、长上下文与高频工具调用都会放大触顶风险。citeturn13view1turn17view0turn13view3  
- **成本结构差异**：OpenAI 的 `gpt-5-codex` 页面给出按 token 计价（并区分 cached input），并提示某些工具存在按 tool call 计费；这对“长任务、多工具回合”的总体成本非常敏感。citeturn13view3turn6search8 Anthropic 则在 rate limits 文档强调月度 spend 限制与可配置工作区限制，意味着生产部署要同时考虑“吞吐上限”和“预算上限”。citeturn17view0  
- **可观测性与审计**：Codex 高级配置提到可启用 OTel 指标管线并输出 API/stream/tool 活动指标，这对大规模运行时的 SLA、成本与安全审计很关键。citeturn6search16（Claude Code 则在其管理/监控模块提供团队分析能力入口，但本报告以公开页面中可引用信息为限。）citeturn10view0  
- **扩展生态**：两者都与 MCP 深度相关：ACP 在 session/new 里允许 Client 提供 MCP servers，并规定 MCP stdio 必须支持、HTTP/SSE 可选；Codex 支持配置 MCP servers 及把 Codex 作为 MCP server 供其他 agent 编排；Claude Code 以 MCP 连接外部工具并提供 tool search 等扩展能力。citeturn18search0turn16search7turn17view4  

### 功能与适配成本对比表

| 维度 | Codex（以 Codex CLI + OpenAI API 为中心） | Claude Code（以 Claude Code/Agent SDK + Anthropic API 为中心） | ACP 集成需要的关键适配 |
|---|---|---|---|
| ACP 接入现状 | 常见通过 `codex-acp` 适配 Codex CLI 为 ACP agent citeturn7view0 | 常见通过 `claude-agent-acp`/Zed SDK adapter，把 Claude Agent SDK/Claude Code 接入 ACP citeturn9view0turn9view1 | 选择“现成 adapter”或自建；自建需实现 session/prompt → 模型 API + tool loop |
| 本地权限/沙箱模型 | Sandbox + approval policy 两层，默认网络关闭，本地依赖 OS 强制沙箱 citeturn13view4turn13view5 | 默认只读，需显式批准；支持 sandboxed bash、写入范围限制与命令黑名单 citeturn11view1 | 将底层“审批”与 ACP `session/request_permission` 对齐；统一 UI 与审计 |
| 认证方式 | ChatGPT 登录或 API key；云端 Codex 需 ChatGPT 登录；CLI 支持 `codex login --with-api-key` citeturn16search0turn16search1 | 首次启动浏览器登录；亦支持 Teams/Enterprise/Console/云厂商 env；支持 apiKeyHelper 脚本 citeturn11view0 | 适配器需把认证状态映射为 ACP 的 auth_required（-32000）与 authenticate 流程 citeturn18search3turn3search0 |
| API 传输与流式 | HTTP REST + SSE（Responses streaming semantic events）citeturn15search2turn15search6turn15search0 | HTTP REST + SSE（content_block_delta 等事件）citeturn14search13turn14search1 | 把 API 流式事件映射为 ACP `session/update`（message/tool_call/progress） |
| 限流模型 | 多维度 RPM/TPM 等，组织/项目层级；429 错误码明确 citeturn13view1turn15search5 | 组织层级 spend + rate limit；token bucket；短时突发可能触发限流 citeturn17view0 | 需要在 adapter 层实现退避重试、并发控制、上下文压缩策略 |
| 扩展性（工具/插件） | 支持 MCP 配置；可将 Codex 作为 MCP server 被其他系统调用 citeturn16search7turn12search8 | skills、hooks、MCP（并对第三方 MCP 安全风险做提示）citeturn17view3turn17view2turn17view4 | 可用 ACP `_meta`/自定义方法扩展 IDE 侧 UX，但必须与权限系统耦合 citeturn18search1turn2search1 |

### 原型落地的推荐步骤（不绑定部署环境）

1) **先跑通“现成 adapter”验证 ACP 控制链路**：  
   - Codex：用 `codex-acp` 作为 ACP agent（README 提供 `OPENAI_API_KEY=... codex-acp` 与 `npx @zed-industries/codex-acp` 用法）。citeturn7view0  
   - Claude：用 `claude-agent-acp` 作为 ACP agent（README 给出 `ANTHROPIC_API_KEY=... claude-agent-acp`）。citeturn9view0  

2) **确定权限策略：把“高风险动作”统一收敛到 ACP permission**：  
   - Codex：把 sandbox/approval policy 设为保守默认、逐步放开；官方建议新手保持默认权限、仅对受信 repo 放宽。citeturn12search12turn13view5  
   - Claude Code：利用其 permission-based architecture 与 sandboxed bash；并遵循其 prompt injection 防护建议（尤其是网络与 MCP）。citeturn11view1turn17view4  

3) **做“协议级”兼容性检查清单**（非常适合 PoC → MVP 的迁移）：  
   - initialize：能力协商缺省为不支持；自定义能力放在 `_meta`。citeturn18search4turn18search1  
   - prompt turn：必须正确处理 cancel、stopReason、以及工具调用生命周期。citeturn2search4turn2search1  
   - transports：本地 stdio 必须遵守“单行 JSON-RPC、stdout 只写 ACP 消息”。citeturn5view0  

4) **准备生产化的两类“压缩/限流”机制**：  
   - 针对 OpenAI：按 RPM/TPM 等维度做令牌桶/队列；参考其限流文档与错误码。citeturn13view1turn15search5  
   - 针对 Anthropic：同时管理 spend 与 rate limit，避免突发；根据限流文档的 token bucket 语义做平滑发送。citeturn17view0  

5) **再决定是否自建 adapter（路径 B）**：当你需要“更强的 IDE 控制权/审计/多模型路由/统一工具系统”时，再用 ACP 官方 SDK 自建，按本文映射把 OpenAI Responses 或 Anthropic Messages/Agent SDK 接进来，并复用 ACP 的 `_meta` + extension methods 做差异化能力。citeturn18search1turn15search0turn14search7