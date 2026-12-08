<div align="center">

# Flow MCP Gateway

**Zero-Dependency OpenAI-Compatible Local API Gateway & Production Runtime for Google Flow**

将本机开源 [GTAI-1/flow-mcp](https://github.com/GTAI-1/flow-mcp) 封装为工业级 **OpenAI 兼容 HTTP 网关 · 严格 FIFO 并发队列 · 多 Key 鉴权与配额 · Windows/macOS 一键部署套件**，让任意自研画布、工作流引擎、脚本或 AI Agent 稳定调用 Google Flow（Nano Banana 2.1 / Omni 1.2 Flash / Veo 3.1）。

<p>
  <img src="https://img.shields.io/badge/Node.js-%3E%3D22.0-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node >= 22" />
  <img src="https://img.shields.io/badge/Dependencies-Zero-0ea5e9?style=flat-square" alt="Zero Dependencies" />
  <img src="https://img.shields.io/badge/API-OpenAI%20Compatible-6366f1?style=flat-square" alt="OpenAI Compatible" />
  <img src="https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-475569?style=flat-square" alt="Cross Platform" />
  <img src="https://img.shields.io/badge/License-MIT-f59e0b?style=flat-square" alt="MIT License" />
</p>

<p>
  <a href="#3-分钟快速上手">快速上手</a> ·
  <a href="#架构与安全边界">架构设计</a> ·
  <a href="#模型与协议能力">模型能力</a> ·
  <a href="./docs/API.md">API 文档</a> ·
  <a href="./docs/MIGRATION_PROMPT.md">AI 一键移植提示词</a> ·
  <a href="#实测排坑与工程经验">工程排坑</a>
</p>

</div>

---

## 为什么需要 Flow MCP Gateway？

直接裸连单标签页的浏览器自动化工具，在接入**自研画布、多节点并行工作流或新电脑迁移**时，极易遇到并发撞车、Windows Edge/Chrome Cookie 互不兼容、卡死掉登录、生图白等服务端放大等工程痛点。本项目以**零第三方 npm 依赖的纯 Node.js 22+ 网关**一次性补齐全部生产短板：

| 维度 | 直接使用原始 `flow-mcp` | 使用 `Flow MCP Gateway` |
| :--- | :--- | :--- |
| **接入协议** | 仅本地 stdio MCP + 私有 JSON RPC | 标准 **OpenAI 风格 REST API**（`/v1/images/generations`、`/v1/videos/generations`、`/media/*`） |
| **并发安全** | 多请求并发驱动同一标签页直接报错 | 内置 **严格 FIFO 串行任务队列**，支持排队序号查询与 `DELETE` 取消 |
| **Windows 兼容性** | Chrome/Edge 混用导致 DPAPI Cookie 失效 | 读取 `chrome-profile/Last Version` **自动匹配原登录浏览器版本**，强制英文 `?hl=en` |
| **故障自愈** | 浏览器或 Node 进程假死需人工重启重登 | **`POST /flow/reset-stuck`** 仅回收 Node 守护进程，**完整保留 CDP 9333 登录态** |
| **首帧出图耗时** | 默认请求服务端放大，单图多等 50–90s | 支持 `download_quality: "original"`（原生 1K）与 `asset:<名>` 复用，跳过冗余上传与放大 |
| **团队内网共用** | 无用户鉴权、管理接口与业务接口混放 | 支持 **`Bearer API Key` + 单 Key 每日配额**，且 `/flow/*` 管理路由**物理锁死仅限 `127.0.0.1`** |
| **换机部署成本** | 需手工配目录、代理、登录与参数 | 内置 `setup.ps1` / `setup.sh` + `npm run login` + **零扣费自检 `npm test`** |

---

## 架构与安全边界

```mermaid
flowchart LR
    subgraph Clients["调用方（任意技术栈）"]
        C1["自研无限画布 / Web 应用"]
        C2["Python / Node / curl 脚本"]
        C3["Antigravity / Claude / Codex / Cursor"]
    end

    subgraph Gateway["Flow MCP Gateway (Node 22+ · 零依赖 · 默认 127.0.0.1:18790)"]
        AUTH["Bearer API Key 鉴权 + 每日配额"]
        QUEUE["严格 FIFO 串行调度队列"]
        MEDIA["HTTP 206 Range 媒体流 + 自动 TTL 清理"]
        ADMIN["/flow/* 管理面（仅限 127.0.0.1 回环）"]
    end

    subgraph Runtime["本机自动化运行时"]
        MCP["GTAI-1/flow-mcp 守护 (127.0.0.1:8787 · stdin 常驻)"]
        CDP["隔离 Chrome / Edge (CDP 9333 · DPAPI 自动匹配)"]
    end

    FLOW["Google Flow (flow.google.com/?hl=en)"]

    C1 & C2 -->|"/v1/* & /media/*"| AUTH --> QUEUE --> MCP
    C1 & C2 --> MEDIA
    C3 -.->|"直连 stdio MCP"| MCP
    ADMIN -.->|"open-browser / new-project / reset-stuck"| MCP
    MCP -->|"Playwright CDP"| CDP --> FLOW
```

> [!IMPORTANT]
> **纵深安全设计**：即使将 `GATEWAY_HOST` 配置为 `0.0.0.0` 供局域网/内网团队共用，所有敏感控制路由（`/flow/open-browser`、`/flow/new-project`、`/flow/reset-stuck`）仍强制校验 `socket.remoteAddress ∈ {127.0.0.1, ::1}`，外部调用方永远无法操控你的浏览器会话；同时 `.gitignore` 强制隔离 `.env`、`chrome-profile/`、`token` 与 `data/`。

---

## 模型与协议能力

| 能力 | 模型标识 | 关键参数与实测特性 |
| :--- | :--- | :--- |
| **文生图 / 参考图生图** | `Nano Banana 2.1` / `Nano Banana Pro` | 支持 `16:9` `9:16` `1:1` `4:3` `3:4`；最多 3 张参考图（本地路径 / `data:` Base64 / HTTP URL / `asset:<名>`）；支持 `original`（快）与 `upscaled`（2K+） |
| **图生视频 / 原生口型** | `Omni 1.2 Flash` | 支持 **3–15s** 连续长镜头、`720p` / `360p`、原生普通话帧级口型与环境声；网关自动将 `max_credits` 提升至 `80` 避免 10–15s 片段被误拦截 |
| **轻量视频生成** | `Veo 3.1 - Lite` | 支持首尾帧（`first_frame` / `last_frame`）与多图参考（`reference_images`）自动互斥校验 |
| **媒体流式分发** | `GET /media/:filename` | 原生支持 **HTTP `206 Partial Content`** Range 拖放与定时 TTL 过期自动清理 |

---

## 3 分钟快速上手

### 环境要求
- **Node.js `>= 22.0`**（`node -v` 检查）与 **Git**
- **Google Chrome** 或 **Microsoft Edge**
- 可访问 `https://flow.google.com/` 的网络环境（如需本地代理，在 `.env` 配置 `FLOW_MCP_PROXY=http://127.0.0.1:7890`）
- 一个 Google 账号（免费账号每日自带积分；Pro / Ultra 计划额度更高）

> [!TIP]
> **路径建议**：Windows 请避开 OneDrive 同步目录（桌面/文档），推荐 `C:\flow-mcp-gateway` 或 `D:\AI\flow-mcp-gateway`；macOS 推荐 `~/flow-mcp-gateway`。

### 第一步：克隆并一键初始化上游 `flow-mcp`

<details open>
<summary><strong>Windows (PowerShell)</strong></summary>

```powershell
git clone https://github.com/ibi6/flow-mcp-gateway.git
cd flow-mcp-gateway
powershell -ExecutionPolicy Bypass -File .\scripts\setup.ps1
```

</details>

<details>
<summary><strong>macOS / Linux (Bash)</strong></summary>

```bash
git clone https://github.com/ibi6/flow-mcp-gateway.git
cd flow-mcp-gateway
bash ./scripts/setup.sh
```

</details>

> 如本机已构建过 `flow-mcp`，可直接复制 `.env.example` 为 `.env` 并将 `FLOW_MCP_DIR` 指向已有目录，无需重复克隆。

### 第二步：首次登录 Google Flow（每台电脑仅需一次）
若使用代理，先编辑 `.env` 设置 `FLOW_MCP_PROXY=http://127.0.0.1:7890`（可选 `FLOW_MCP_BROWSER=edge` 或 `chrome`），然后执行：

```bash
npm run login
```

在弹出的独立浏览器窗口中完成 **Google 登录** → 确认地址栏带 **`?hl=en`** → 点击 **New project** 进入任意项目，保持窗口常开即可。

### 第三步：零扣费自检并启动网关

```bash
# 1. 运行自动化零积分自检（验证 FIFO 队列、API Key 鉴权与 Flow 会话状态）
npm test

# 2. 启动 OpenAI 兼容 HTTP 网关（默认 http://127.0.0.1:18790）
npm start
```

---

## 三种集成方式

### 1. 接入自研画布 / 后端程序（HTTP API）
完整接口说明与 Python / curl 示例见 **[docs/API.md](./docs/API.md)**：

```javascript
// 提交异步视频任务（自动排队，不撞车）
const { task_id } = await fetch('http://127.0.0.1:18790/v1/videos/generations', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    model: 'Omni 1.2 Flash',
    prompt: 'One continuous 8-second handheld live-action shot from the exact first frame. Quiet campus breeze.',
    duration: 8,
    ratio: '16:9',
    resolution: '720p',
    first_frame: 'http://127.0.0.1:18790/media/img_example.png'
  })
}).then((r) => r.json())

// 轮询任务进度与最终视频 URL
const task = await fetch(`http://127.0.0.1:18790/v1/videos/tasks/${task_id}`).then((r) => r.json())
```

> [!TIP]
> 想让 AI 助手一键把这套能力集成到你现有的 React / Vue / Next.js / Python 画布项目中？直接复制 **[docs/MIGRATION_PROMPT.md](./docs/MIGRATION_PROMPT.md)** 里的标准化移植提示词发给 AI 即可。

### 2. 接入 AI 编程工具（Antigravity / Claude Code / Codex / Cursor）
在客户端 MCP 配置中添加（将路径替换为本机绝对路径）：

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

### 3. 使用上游可视化控制面板（Studio）
```bash
cd vendor/flow-mcp && npm run studio
# 浏览器打开 http://127.0.0.1:8787
```

---

## 内网团队共用与合规说明

如需通过局域网、Tailscale 或 Cloudflare Tunnel 与小团队内部共用：

```env
GATEWAY_HOST=0.0.0.0
GATEWAY_API_KEYS=sk-team-alice,sk-team-bob
GATEWAY_DAILY_LIMIT_PER_KEY=30
```

> [!CAUTION]
> **风控与条款提醒**：本工具操作的是你个人的 Google Flow 网页会话与积分，**仅适用于个人开发与小范围内部测试**。严禁将其包装为公开商业 API 对外转售或高并发刷量，否则可能导致触发验证码、账号限频或违反 Google 服务条款。

---

## 实测排坑与工程经验

<details open>
<summary><strong>点击展开 7 条真实踩坑总结</strong></summary>

1. **换电脑不要直接拷贝 `chrome-profile`**：Windows 浏览器 Cookie 使用本机 DPAPI 密钥加密，跨机拷贝会失效；新电脑直接跑一次 `npm run login` 最快。
2. **同一台机器固定使用一款浏览器**：不要先用 Edge 登录再切 Chrome（或反之）；保持 `.env` 中 `FLOW_MCP_BROWSER=auto` 即可按 `Last Version` 自动锁定同一浏览器。
3. **页面必须保持英文 `?hl=en`**：底层通过英文按钮文案定位元素，若页面跳回中文会导致点击超时。
4. **保持屏幕亮屏 / 不休眠**：浏览器窗口在真实渲染，系统休眠或锁屏会导致任务停滞。
5. **生图加速 50–90 秒**：当生成的图片仅用于 `720p` 视频首帧时，传 `download_quality: "original"`（原生 1K）即可，无需触发 Flow 的服务端放大排队。
6. **卡死无损自愈**：若 Flow 标签页状态异常，调用 `POST http://127.0.0.1:18790/flow/reset-stuck` 即可只重启 Node 守护并秒级重连，不关闭浏览器、不丢登录态。
7. **Omni 1.2 Flash 语音失败重试守则**：遇到 `Audio generation failed` 时，请保留提示词中完整的中文台词引号、只精简英文修饰语后重试——删掉引号会让模型脱离剧本自行胡编台词。

</details>

---

## 项目结构

```text
flow-mcp-gateway/
├── src/
│   ├── server.mjs          # OpenAI 兼容 HTTP 网关、鉴权配额、HTTP 206 Range 媒体流
│   ├── flow-client.mjs     # FlowMcpClient、FIFO 串行队列、stdin 守护与 reset-stuck 自愈
│   ├── browser.mjs         # 跨平台 Chrome/Edge 探测、Windows DPAPI Cookie 匹配与可见拉起
│   └── config.mjs          # 零依赖 .env 加载与路径/代理自动解析
├── scripts/
│   ├── setup.ps1           # Windows 一键克隆与构建上游 GTAI-1/flow-mcp
│   ├── setup.sh            # macOS / Linux 一键初始化脚本
│   ├── login.mjs           # 首次登录独立浏览器引导工具
│   └── smoke-test.mjs      # 零积分自动化单元测试与连通性冒烟检查
├── docs/
│   ├── API.md              # 完整 REST API 参考与 curl / Python 示例
│   └── MIGRATION_PROMPT.md # 给 AI 助手的标准化一键移植提示词
├── .env.example            # 完整环境变量模板（不含任何真实密钥）
└── LICENSE                 # MIT License（含上游 GTAI-1/flow-mcp 致谢）
```

---

## 致谢与许可

- 底层 Google Flow 浏览器自动化核心来自上游开源项目 **[GTAI-1/flow-mcp](https://github.com/GTAI-1/flow-mcp)**（ISC License），安装脚本会自动独立拉取至 `./vendor/flow-mcp`。
- 本仓库代码、脚本与文档以 **[MIT License](./LICENSE)** 开源。
