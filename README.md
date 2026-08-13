# deepseek-agent-mcp

把一个 DeepSeek 智能体（`deepseek-v4-pro`，也就是当前这个 agent 背后跑的模型）打包成 **MCP Server**，让别的 Agent（Claude Desktop、Cursor、DSH 自身、或任何 MCP 客户端）都能把它当工具调用，帮你完成任务。

- 传输：`stdio`（MCP 最通用的传输方式，所有客户端都支持）
- 工具：`delegate_task` —— 把任务交给 DeepSeek，返回它的回答
- 零构建运行时依赖：只依赖 `@modelcontextprotocol/sdk` + `zod`，API 调用用 Node 内置 `fetch`

## 1. 安装与启动

要求 Node.js ≥ 20。

```bash
cd deepseek-agent-mcp
npm install        # 会顺便执行 prepare -> 编译出 dist/
npm run build      # 手动编译
npm start          # 运行 stdio MCP server（node dist/index.js）
```

### 凭据（API Key）

按顺序读取，命中即用：

1. 环境变量 `DEEPSEEK_API_KEY`
2. DSH 自己的凭据文件 `~/.dsh/.credentials.yaml`（形如 `DEEPSEEK_API_KEY: sk-...`）

> 第 2 条对 DSH 特别有用：DSH 的 stdio MCP 启动器会**清除**环境中看起来像凭据的变量，但凭据文件不受影响，所以不用在 DSH 配置里再写一遍 key。

### 可选环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `DEEPSEEK_API_KEY` | 从 `~/.dsh/.credentials.yaml` 回退 | DeepSeek API Key |
| `DEEPSEEK_BASE_URL` | `https://api.deepseek.com` | API 端点（内部网关可覆盖） |
| `DEEPSEEK_MCP_MODEL` | `deepseek-v4-pro` | 默认模型（`deepseek-v4-pro` / `deepseek-v4-flash`） |

## 2. 工具：`delegate_task`

把任务或问题交给 DeepSeek 智能体，返回它的回答。无状态调用：把上下文一次性写进 `task`（或可选的 `system`）。

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `task` | string | ✅ | — | 要委托的任务/问题，尽量写清目标、上下文、期望输出 |
| `system` | string | — | — | 可选系统提示：人设、约束、输出格式 |
| `model` | enum | — | `deepseek-v4-pro` | `deepseek-v4-pro` 或 `deepseek-v4-flash` |
| `reasoning_effort` | enum | — | `high` | `off`（关闭思考，最快）/ `high` / `max` |
| `max_tokens` | int | — | `8192` | 回答最大输出 token（上限 256000） |

返回内容块：`[reasoning]`（若有思考过程）→ 正文回答 → `[usage]`（token 用量）。

## 3. 接入不同的 Agent

### 3.1 接入 DSH（本机）

DSH 用 `@deepseek-ai/dsh-mcp-client` 插件加载 stdio MCP server。把下面这段插到你的 `cordis.yml`（或作为 `--config` 指定的 overlay 文件）：

```yaml
- insert:
    - id: deepseek-agent-mcp
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: deepseek
        transport: stdio
        command: node
        args: ['D:/dsh/deepseek-agent-mcp/dist/index.js']
        cwd: D:/dsh/deepseek-agent-mcp
        env: {}
        # 思考型任务可能超过默认 60s，放宽到 5 分钟
        toolCallTimeoutMs: 300000
```

接入后，DSH 里的工具名会是 `mcp__deepseek__delegate_task`。

### 3.2 接入 Claude Desktop

编辑 `claude_desktop_config.json`（macOS `~/Library/Application Support/Claude/claude_desktop_config.json`，Windows `%APPDATA%\Claude\claude_desktop_config.json`）：

```json
{
  "mcpServers": {
    "deepseek": {
      "command": "node",
      "args": ["D:/dsh/deepseek-agent-mcp/dist/index.js"],
      "env": { "DEEPSEEK_API_KEY": "sk-..." }
    }
  }
}
```

### 3.3 接入 Cursor / 其它支持 `mcp.json` 的客户端

项目根目录 `.cursor/mcp.json`（或通用 `.mcp.json`）：

```json
{
  "mcpServers": {
    "deepseek": {
      "command": "node",
      "args": ["D:/dsh/deepseek-agent-mcp/dist/index.js"],
      "env": { "DEEPSEEK_API_KEY": "sk-..." }
    }
  }
}
```

## 4. 验证

```bash
npm run build      # 编译
npm run test:api   # 直接打 DeepSeek API，验证 key/端点/模型/思考参数
npm run test:mcp   # 进程内 MCP 往返（InMemoryTransport）：listTools + 一次真实 delegate_task
npm run smoke      # （真实环境）通过 MCP stdio 起子进程，listTools + 一次真实 delegate_task
```

> `test:mcp` 用 SDK 自带的 `InMemoryTransport` 做完整 MCP 握手，不依赖子进程管道，因此也能在禁止 named-pipe 的沙箱里运行。`smoke` 走真正的 stdio 子进程，适合在本地/CI 跑。

## 5. 说明与边界

- 本 server 暴露的是 **DeepSeek 模型本体**（`deepseek-v4-pro`），做的是**无状态单轮调用**；它**不**携带当前 DSH 会话的工作区、文件读写工具或子 agent 编排能力。
- 如果要让别的 Agent 复用「带工具、能改工作区」的完整 DSH agent，应当改用 DSH 提供的 headless SDK / JSON-RPC 入口（`examples/headless-agent`、`python/sdk`），而不是这个 MCP 包装。
- 调用按 DeepSeek 官方 API 计费；`reasoning_effort: high/max` 会消耗更多 reasoning token。

## 6. 扩展

- 加工具：在 `src/server.ts` 里再 `server.registerTool(...)` 即可。
- 换传输：如需 Streamable HTTP，把 `StdioServerTransport` 换成 `StreamableHTTPServerTransport`，DSH 侧改 `transport: streamable-http` + `url`。
