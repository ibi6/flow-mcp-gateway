# 一键移植提示词（发给任意自研画布 / 第三方项目的 AI 助手）

将下面完整提示词直接复制到你的目标项目里（Cursor / Claude Code / Antigravity / Codex 均可），AI 会自动把 `flow-mcp` 接入你自己的项目架构：

```markdown
请为当前项目集成 Google Flow 本地生成引擎（基于开源 `GTAI-1/flow-mcp` 与 `flow-mcp-gateway` 规范），提供稳定的文生图、参考图生图与图生视频能力。

### 一、集成方式（二选一，优先选方式 A）
- **方式 A（推荐，解耦最干净）**：对接已启动的 `flow-mcp-gateway`（默认 `http://127.0.0.1:18790`），直接调用标准接口：
  - `GET /health`、`GET /v1/models`、`GET /flow/status`
  - `POST /v1/images/generations`（参数：`model`, `prompt`, `aspect_ratio`, `download_quality`, `response_format`, `reference_images`）
  - `POST /v1/videos/generations` → 轮询 `GET /v1/videos/tasks/:task_id`（参数：`model`, `prompt`, `duration`, `ratio`, `resolution`, `first_frame`, `last_frame`, `reference_images`）
  - `POST /flow/reset-stuck`（卡死自愈，不关浏览器）
- **方式 B（内嵌直连 `flow-mcp`）**：直接驱动本机 `flow-mcp`（`http://127.0.0.1:8787` + 请求头 `x-flow-token: <~/.flow-mcp/token>`）：
  - 拉起 `node <flow-mcp>/dist/index.js` 时必须保持 `stdin` 管道打开（stdio MCP 进程关闭 stdin 会退出）；
  - 内部必须加 **FIFO 串行队列锁**（单标签页不可并发撞车）；
  - 通过 `POST /api/generate` + 20 秒分段轮询 `POST /api/wait` 取回成品本地路径，中止/超时必须调 `POST /api/cancel`。

### 二、必须落实的 7 条防坑铁律
1. **强制英文界面 `?hl=en`**：Flow DOM 选择器依赖英文按钮名，打开浏览器必须使用 `https://flow.google.com/?hl=en`。
2. **Windows Cookie 自动匹配**：根据 `~/.flow-mcp/chrome-profile/Last Version` 匹配 Chrome/Edge 可执行文件（`FLOW_MCP_CHROME`），不混用浏览器。
3. **代理透传**：若本机使用本地代理，将 `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY=127.0.0.1,localhost` 传给 `flow-mcp`，给浏览器加 `--proxy-server`。
4. **Frames 与 Ingredients 互斥**：视频生成中 `first_frame/last_frame` 与 `reference_images` 二选一不可混传，参考图上限 3 张；已存在于 Flow 项目的素材可传 `"asset:<名称>"` 跳过重复上传。
5. **积分上限与速度优化**：Omni 1.2 Flash 10–15s@720p 的 `max_credits` 至少设为 `80`；作为 720p 视频首帧的生图一律用 `download_quality: "original"`（省去 50–90 秒服务端放大）。
6. **口型视频重试原则**：若遇到 `Audio generation failed`，重拍时**严禁删掉中文台词引号**（删引号会让模型自行胡编台词），应保留引号精简修饰词后重试。
7. **零扣费自检**：实现完成后先提供不消耗积分的健康检查与状态探测验证步骤。

请先读取当前项目目录结构，给出接入方案后再分步实现。
```
