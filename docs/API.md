# HTTP API 参考文档

默认监听地址：`http://127.0.0.1:18790`。  
若在 `.env` 中配置了 `GATEWAY_API_KEYS`，所有 `/v1/*` 与 `/media/*` 请求需携带：
```http
Authorization: Bearer <YOUR_API_KEY>
```

---

## 1. 健康检查与模型列表

```bash
# 健康检查（免鉴权）
curl http://127.0.0.1:18790/health

# 模型目录
curl -H "Authorization: Bearer sk-your-key" http://127.0.0.1:18790/v1/models
```

---

## 2. 本机管理接口（仅限 `127.0.0.1` 回环访问）

```bash
# 查看 Flow 连接状态与剩余积分（运行任务时建议不加 detailed=1）
curl "http://127.0.0.1:18790/flow/status?detailed=1"

# 弹出可见浏览器进行首次登录
curl -X POST http://127.0.0.1:18790/flow/open-browser \
  -H "Content-Type: application/json" -d '{}'

# 在 Flow 中新建干净项目
curl -X POST http://127.0.0.1:18790/flow/new-project \
  -H "Content-Type: application/json" -d '{"title":"Episode 01"}'

# 卡死自愈（仅重启 flow-mcp Node 进程，不关浏览器、不丢登录态）
curl -X POST http://127.0.0.1:18790/flow/reset-stuck \
  -H "Content-Type: application/json" -d '{}'
```

---

## 3. 生图 / 参考图生图 (`POST /v1/images/generations`)

支持文生图与最多 3 张参考图（本地绝对路径、`data:image/...;base64,...`、HTTP URL 或 Flow 资产句柄 `asset:<名称>`）。

```bash
curl -X POST http://127.0.0.1:18790/v1/images/generations \
  -H "Content-Type: application/json" \
  -d '{
    "model": "Nano Banana 2.1",
    "prompt": "Candid 35mm natural daylight portrait inside a sunlit university library",
    "aspect_ratio": "16:9",
    "download_quality": "original",
    "response_format": "url",
    "reference_images": []
  }'
```

返回示例：
```json
{
  "created": 1765180000,
  "model": "Nano Banana 2.1",
  "credits": 0,
  "data": [
    {
      "url": "http://127.0.0.1:18790/media/img_1765180000_a1b2c3d4.png"
    }
  ]
}
```
> 提示：作为 720p 视频首帧使用时建议传 `"download_quality": "original"`（原生 1K），可省去 50–90s 服务端放大时间；确需 2K/4K 高清图时再传 `"upscaled"`。

---

## 4. 图生视频 / 原生口型视频 (`POST /v1/videos/generations`)

采用异步排队模式：提交立即返回 `202 Accepted` 与 `task_id`，再轮询 `GET /v1/videos/tasks/:task_id`。

> ⚠️ Flow Composer 规则：`first_frame` / `last_frame`（首尾帧模式）与 `reference_images`（多图参考模式）二选一。

```bash
# 1) 提交任务
curl -X POST http://127.0.0.1:18790/v1/videos/generations \
  -H "Content-Type: application/json" \
  -d '{
    "model": "Omni 1.2 Flash",
    "prompt": "One continuous 8-second handheld live-action shot from the exact first frame. 0.4-4.5s: Student speaks warmly in Mandarin: \"下个月这楼就闭馆了。\" Natural room acoustics, no music.",
    "duration": 8,
    "ratio": "16:9",
    "resolution": "720p",
    "first_frame": "/path/to/first_frame.png"
  }'

# 2) 轮询进度与成片 URL
curl http://127.0.0.1:18790/v1/videos/tasks/<task_id>

# 3) 取消仍在排队中的任务
curl -X DELETE http://127.0.0.1:18790/v1/videos/tasks/<task_id>
```

---

## 5. Python 调用示例

```python
import time, requests

BASE = "http://127.0.0.1:18790"
HEADERS = {"Authorization": "Bearer sk-your-key"}  # 本地无鉴权时可留空

# 生图
img = requests.post(
    f"{BASE}/v1/images/generations",
    headers=HEADERS,
    json={
        "model": "Nano Banana 2.1",
        "prompt": "Candid 35mm film still of a quiet sunlit campus library, no people",
        "aspect_ratio": "16:9",
        "response_format": "url",
    },
    timeout=300,
).json()
img_url = img["data"][0]["url"]

# 提交视频任务
sub = requests.post(
    f"{BASE}/v1/videos/generations",
    headers=HEADERS,
    json={
        "model": "Omni 1.2 Flash",
        "prompt": "Slow gentle push-in across sunlit library shelves, quiet room ambience.",
        "duration": 8,
        "ratio": "16:9",
        "resolution": "720p",
        "first_frame": img_url,
    },
    timeout=30,
).json()

# 轮询结果
task_id = sub["task_id"]
while True:
    st = requests.get(f"{BASE}/v1/videos/tasks/{task_id}", headers=HEADERS, timeout=15).json()
    if st["status"] == "completed":
        print("Video ready:", st["url"])
        break
    if st["status"] in ("failed", "cancelled"):
        raise RuntimeError(st.get("error"))
    time.sleep(4)
```
