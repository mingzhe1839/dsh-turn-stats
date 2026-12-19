# dsh-turn-stats

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

> Per-turn latency, throughput, and token accounting pill for DeepSeek Harness (DSH).

DeepSeek Harness 客户端插件：在每条回答下方操作栏最右端新增「本轮」胶囊，实时展示该轮耗时、首字延迟（TTFT）、输出速度（TPS）、输入 / 输出及缓存命中率。

```text
⧉  👍 👎 ⑂  [用量 12.8M tok]  04:03  [本轮 8.4s · 首字 0.7s · 54 tok/s · 入 12.3k · 出 456 · 缓存 96%]
```

## 核心特性

- **回放历史同样有首字与速度**：直接从会话事件窗口及 `assistant/message` 压包流（`time0` + 累积 `dt`）解码，刷新页面后历史轮次依然完整展示 TTFT 与 TPS。
- **共享订阅与增量渲染**：全会话共享单个 `eventSource` 订阅与折叠缓存，流式生成期间已完成的历史轮次胶囊不重复重算与重渲染。
- **完整悬停明细**：包含第几轮/步数、墙钟耗时、模型用时、平均首字（与首步差 > 0.2s 时显示）、输出速度、输入/缓存读/缓存写/输出（含推理 token）及缓存命中率。
- **极简零依赖 + 错误隔离**：仅使用外壳静态模块 `react`，不修改 DSH 源码、不注入 DOM、内置 React ErrorBoundary 防止异常影响宿主界面。

## 安装方式

将本目录链接或复制到 DeepSeek Harness 的本地插件目录，并按客户端插件配置启用即可（标准 `dsh.client` bundle 形态，导出 `./client` 与 `./index.js`）。

## 指标口径

| 指标 | 说明 |
| :--- | :--- |
| 耗时 | `turn/start` → `turn/end` 墙钟时间（含工具等待） |
| 首字（TTFT） | `step/start` → 该步首个有效 token（实时流优先，回放时解包 `stream`） |
| 输出速度 | Σ 输出 token ÷ Σ（首字 → 该步完成），与官方 TPS 口径一致 |
| Token 桶 | 按 step 求和；缓存读写/推理等桶仅在每步均上报时展示，避免偏低估算 |

## 开源协议

基于 [MIT License](LICENSE) 开源。
