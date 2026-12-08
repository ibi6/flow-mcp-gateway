# Flow MCP Gateway

将本机开源 [GTAI-1/flow-mcp](https://github.com/GTAI-1/flow-mcp)（Google Flow 自动化驱动）封装为**零依赖、一键部署、支持 Windows/macOS、OpenAI 兼容协议 + 串行排队队列 + 多 Key 鉴权 + 防卡死自愈**的独立本地网关与新电脑部署套件。

直接复用你本机 Google Flow 账号积分，支持在任意自研画布、Web 项目、脚本或 AI 助手中调用 **Nano Banana 2.1 / Pro（生图）**、**Omni 1.2 Flash（3–15s 原生口型视频）** 与 **Veo 3.1 - Lite**。

```text
自研画布 / 脚本 / curl / Python
        │  HTTP OpenAI 协议 (Bearer Key + 每日限额 + FIFO 串行排队)
        ▼
flow-mcp-gateway (127.0.0.1:18790，零 npm 依赖纯 Node 22+)
        │  本机 HTTP + x-flow-token (stdin 常驻守护 + /flow/reset-stuck 自愈)
        ▼
GTAI-1/flow-mcp (127.0.0.1:8787)
        │  Playwright CDP (9333，Windows Edge/Chrome DPAPI Cookie 自动匹配 + ?hl=en)
        ▼
独立 Chrome / Edge 窗口 (~/.flow-mcp/chrome-profile) ──> https://flow.google.com/?hl=en
```

---

## 核心特性

- **零运行时依赖**：纯 Node.js（>= 22）实现，无需数据库、无需构建，拉下来就能跑。
- **新电脑一键装好**：内置 `scripts/setup.ps1`（Windows）与 `scripts/setup.sh`（macOS/Linux），自动拉取并编译上游 `GTAI-1/flow-mcp`。
- **Windows DPAPI Cookie 自动匹配**：读取 `~/.flow-mcp/chrome-profile/Last Version` 自动匹配登录时使用的 Edge 或 Chrome，避免混用浏览器导致 Cookie 失效。
- **严格 FIFO 串行队列**：解决 Flow 单标签页并发撞车报错问题，多人或画布多节点并发请求自动有序排队。
- **防卡死一键自愈（`POST /flow/reset-stuck`）**：仅重启卡死的 `flow-mcp` Node 进程，**完整保留 CDP 9333 浏览器的 Google 登录态**。
- **内网/小团队安全分享模式**：支持 `GATEWAY_API_KEYS` 多 Key Bearer 鉴权 + 每日配额限流，且 `/flow/*` 管理路由**强制仅限本机回环（`127.0.0.1`）访问**，外部调用方无法触碰浏览器管理接口。
- **原图/放大按需控制**：给 720p 视频做首帧时默认 `download_quality: "original"`（原生 1K），直接省去 50–90 秒无意义的服务端放大等待。

---

## 新电脑 3 分钟上手指南

### 1. 环境准备
- **Node.js 22+**（运行 `node -v` 检查）
- **Git**
- **Google Chrome** 或 **Microsoft Edge**
- 可访问 `https://flow.google.com/` 的网络环境（如需代理，在 `.env` 配置 `FLOW_MCP_PROXY=http://127.0.0.1:7890`）
- 一个 Google 账号（免费账号每日自带积分；Pro/Ultra 计划额度更高）

> ⚠️ **目录提醒**：Windows 请勿放到 OneDrive 同步目录（如桌面/文档），建议放到 `C:\flow-mcp-gateway` 或 `D:\AI\flow-mcp-gateway`；macOS 建议放到 `~/flow-mcp-gateway`。

### 2. 一键克隆并构建上游 `flow-mcp`

**Windows (PowerShell)**：
```powershell
git clone https://github.com/ibi6/flow-mcp-gateway.git
cd flow-mcp-gateway
powershell -ExecutionPolicy Bypass -File .\scripts\setup.ps1
```

**macOS / Linux**：
```bash
git clone https://github.com/ibi6/flow-mcp-gateway.git
cd flow-mcp-gateway
bash ./scripts/setup.sh
```

> 如果本机已经编译过 `flow-mcp`（例如在 `E:\AI\flow-mcp`），可直接复制 `.env.example` 为 `.env`，把 `FLOW_MCP_DIR` 指向已有目录，跳过重复克隆。

### 3. 首次登录 Google Flow（只需一次）
如使用代理，先编辑 `.env` 填入 `FLOW_MCP_PROXY=http://127.0.0.1:7890`（也可指定 `FLOW_MCP_BROWSER=edge` 或 `chrome`），然后执行：
```bash
npm run login
```
在弹出的独立浏览器窗口中：
1. 手动登录你的 Google 账号；
2. 确保地址栏保持英文界面 `?hl=en`，点击 **New project** 进入一个项目；
3. 保持浏览器窗口开启（登录态保存在 `~/.flow-mcp/chrome-profile`）。

### 4. 启动网关并做零扣费自检
```bash
# 零积分自检（验证排队队列、鉴权与 Flow 状态）
npm test

# 启动 OpenAI 兼容 HTTP 网关（默认 http://127.0.0.1:18790）
npm start
```

---

## 3 种使用方式

### 方式 1：接进自研画布 / 任意后端程序（OpenAI 兼容 HTTP API）
完整接口文档与 `curl` / Node.js / Python 示例见 **[docs/API.md](./docs/API.md)**：
- `GET /health` · `GET /v1/models`
- `GET /flow/status?detailed=1` · `POST /flow/new-project` · `POST /flow/reset-stuck`
- `POST /v1/images/generations`（同步返回 `url` / `b64_json`）
- `POST /v1/videos/generations` → `GET /v1/videos/tasks/:task_id`（异步排队轮询）
- `GET /media/:filename`（支持 HTTP `206 Range` 视频秒拖）

如果你想让 AI 助手一键把这套能力移植进你的另一个画布/项目，直接复制 **[docs/MIGRATION_PROMPT.md](./docs/MIGRATION_PROMPT.md)** 发给 AI 即可。

### 方式 2：接进 AI 编程助手（Antigravity / Claude Code / Codex / Cursor）
在 MCP 配置中添加（指向 `./vendor/flow-mcp/dist/index.js` 或你自己的 `flow-mcp` 路径）：
```json
{
  "mcpServers": {
    "flow": {
      "command": "node",
      "args": ["/absolute/path/to/flow-mcp-gateway/vendor/flow-mcp/dist/index.js"]
    }
  }
}
```
重启 AI 工具后直接用自然语言说「检查我的 Flow 状态」即可。

### 方式 3：使用上游自带控制面板（Studio）
```bash
cd vendor/flow-mcp
npm run studio
# 浏览器打开 http://127.0.0.1:8787
```

---

## 内网 / 熟人共用配置与合规提示

如需让局域网或 Tailscale / Cloudflare Tunnel 后的熟人共用：
1. 在 `.env` 中配置：
   ```env
   GATEWAY_HOST=0.0.0.0
   GATEWAY_API_KEYS=sk-team-alice,sk-team-bob
   GATEWAY_DAILY_LIMIT_PER_KEY=30
   ```
2. 所有 `/v1/*` 与 `/media/*` 会自动强制要求 `Authorization: Bearer <key>`；所有 `/flow/*` 管理接口依然只允许本机 `127.0.0.1` 访问。
3. **风控与合规提示**：本工具驱动的是你个人的 Google Flow 网页会话与积分，**仅限个人开发与小范围内部测试自用**，请勿将其打包为公开商业 API 对外售卖，以免触发账号验证码、限频或违反 Google 服务条款。

---

## 常见问题与排坑清单

| 现象 | 根因与解决办法 |
|---|---|
| 换电脑拷贝了 `chrome-profile` 却掉登录 | Windows Cookie 使用本机 DPAPI 密钥加密，不可跨机拷贝；在新电脑跑一次 `npm run login` 即可 |
| 本机突然掉登录 | 混用了 Chrome 和 Edge 打开同一个 Profile；保持 `FLOW_MCP_BROWSER=auto` 或固定同一款浏览器 |
| 报错找不到按钮 / 界面变中文 | Flow 界面必须带 `?hl=en`；通过 `npm run login` 打开或在地址栏末尾补 `?hl=en` |
| 视频 10–15 秒报积分超限 | 网关已默认将 `max_credits` 设为 `80`（Omni 1.2 Flash 15s@720p 最高 60 积分） |
| Flow 标签页偶发假死 | 调用 `POST http://127.0.0.1:18790/flow/reset-stuck`（仅重启 Node 守护，不关浏览器） |
| 两次生成之间等待偏久 | 上游 `flow-mcp` 默认随机休眠 25–70s 防风控，可在 `.env` 中调整 `FLOW_MCP_PAUSE_MIN_S` / `FLOW_MCP_PAUSE_MAX_S` |
| `Omni 1.2 Flash` 报错 `Audio generation failed` | 重试时保留完整引号内的中文台词、仅精简英文修饰词，不要删掉引号（删引号会导致模型自由发挥胡编台词） |

---

## 致谢与协议

- 底层自动化核心感谢上游开源项目 [GTAI-1/flow-mcp](https://github.com/GTAI-1/flow-mcp)（ISC License）。
- 本仓库网关、脚本与文档采用 [MIT License](./LICENSE) 开源。
