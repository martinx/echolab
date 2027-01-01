# EchoLab — 本地优先的英语精听与跟读 AI 工作台

[English](./README.md) | [简体中文](./README.zh-CN.md) | **[产品主页 Landing Page](https://martinx.github.io/echolab/)** | **[Chrome 伴侣插件](https://chromewebstore.google.com/detail/hfelfahdalkblfcpkkgpcgoceanankjl)**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Bun](https://img.shields.io/badge/Runtime-Bun%20%2B%20SQLite-black.svg)](https://bun.sh)
[![Chrome Extension](https://img.shields.io/badge/Chrome%20Extension-EchoLab%20Companion-4285F4.svg)](https://chromewebstore.google.com/detail/hfelfahdalkblfcpkkgpcgoceanankjl)
[![Docker](https://img.shields.io/badge/Docker-Compose%20Ready-2496ED.svg)](./docker-compose.yml)
[![Ollama Compatible](https://img.shields.io/badge/Local%20LLM-Ollama%20%2F%20OpenAI--Compat-7c3aed.svg)](https://ollama.com)

**EchoLab** 是一款完全本地优先的英语精听、习语积累与口语跟读工作台，专为开发者与技术从业者打造：通过 **Chrome 伴侣插件** 一键导入 YouTube 技术访谈与工程演讲，底层采用 **Bun 原生 SQLite** 持久化，结合 **本机 Ollama 大模型**（或任意 OpenAI 兼容 API），把“听不懂连读、背不住习语、说不出地道表达”拆解成高效闭环。

![EchoLab 三栏工作台 · Dario Amodei TIME 访谈与本机 qwen3.5:9b 原句精讲](./docs/assets/ai-deep-dive-v2.png)

<details>
<summary>展开查看更多实景截图（三栏工作台、⌘K 视频库、本机 Ollama 设置）</summary>

| 三栏精听工作台 | ⌘K 视频素材库 |
| :---: | :---: |
| ![Studio Overview](./docs/assets/studio-overview-v2.png) | ![Video Library](./docs/assets/video-library-v2.png) |

![本机 Ollama 与 AI 模型设置](./docs/assets/settings-ai-v2.png)

</details>

---

## 核心功能

- **Chrome / Arc / Edge 伴侣插件 + 智能双方案导入（`⌘K` 视频素材库）**
  - 安装 [**EchoLab Companion 插件**](https://chromewebstore.google.com/detail/hfelfahdalkblfcpkkgpcgoceanankjl)（或在 EchoLab 导入向导里直接点 **「下载插件包 (.zip)」** 离线加载），在任意已登录的 YouTube 页面点一下图标即可 1 秒把标题、章节与毫秒级英文字幕送进本地 SQLite——**免 `cookies.txt`、免 `yt-dlp`、免系统磁盘授权**。
  - 同时支持粘贴链接/ID 自动抓取、YouTube 原生「显示转录稿」2 行格式直接复制粘贴、`.vtt/.srt` 上传，自动清洗 `&gt;&gt;` 等 HTML 转义字符。
- **Bun 原生 SQLite 持久化 + 多模型 AI 独立隔离 + 完整离线学习包**
  - 所有视频与 AI 解析按 **`模型 + 语言模式 + 切分时长`** 分区存储在 **`data/echolab.db`**，在 `qwen3.5:9b`、`gemma3:12b` 与云端 API 之间切换互不覆盖。
  - 全片生成完毕后可在视频素材库一键导出单个 **`.echolab-pack.json`** 离线学习包（未全片生成完毕自动禁止导出，杜绝半成品），无 GPU 或离线环境一键导入即可直接学习。
- **可抢占后台预热 + 右侧「本句速览」自动整句精讲**
  - 左侧栏底部常驻紧凑型 AI 本地包进度卡，实时追踪已落库段数、词数与当前预热步骤；服务端单槽位 GPU 抢占 + 流式中断 + `num_predict` 上限保证前台点击永不排队卡顿。
  - 右侧「跟随字幕」模式下自动 0ms 展示已预热整句拆解（意译 / 意群主干 / 连读陷阱），未预热句停顿自动流式补齐，免重复点击。
- **真人词典发音 + 常驻异步 Edge-TTS 神经语音引擎**
  - 单词优先播放词典真人音频，长句由常驻异步 `edge-tts` 守护进程 1 秒内出声（消除冷启动），并支持自建 Kokoro 与浏览器语音回退。
- **点词一键入本 + 5-Tab 深度语义面板**
  - 点击当前句下方任意单词按钮（或在字幕中划选多词短语），自动关联全片语境并入本。5 个深度 Tab：**语境**、**AI 精讲（SSE 逐字流式输出）**、**释义**、**习语**、**听辨**。
- **双模式口语训练 + 智能视频库 + 语境挖空 SRS 闪卡**
  - **跟读 AB 对比（`V`）** + **自由复述 AI 工程师润色**；视频库支持最新+高频动态单行口音/主题筛选、两步安全删除与语境挖空原声闪卡。

---

## 快速开始

### 环境要求

- **必需（启动即可体验内置原创 MIT 演练课程）**：[Bun](https://bun.sh)（`>= 1.1`）
- *（可选，用于 YouTube 一键导入）* Python 3 + `yt-dlp`（macOS：`brew install yt-dlp`；Linux / Windows WSL：`pip install yt-dlp` 或 `uvx`）；不安装时仍可直接手动粘贴 `.vtt` / `.srt` 字幕。
- *（可选，用于本机 AI 助教）* [Ollama](https://ollama.com)
- *（可选，用于 Microsoft Edge 神经语音）* `edge-tts`（`pip install edge-tts` 或 `uvx`）；未安装时自动回退至浏览器语音或你自建的本机 Kokoro 服务。

> 随时打开右上角 **设置（`,`）→ 备份恢复** 即可查看 **本地环境诊断**，一目了然看到各可选依赖的状态。

### 方式一：拉代码本地直跑（Mac / Apple Silicon 最推荐）

```bash
git clone https://github.com/martinx/echolab.git
cd echolab
bun install
bun run dev
```

打开 **`http://127.0.0.1:5175`**（推荐 Chrome / Edge / Arc / Brave）。默认使用 Bun 原生内置 **SQLite**（`data/echolab.db`，零外部数据库配置）持久化视频与多模型 AI 解析，并自带预置离线 AI 解析的原创 MIT 演练课程。

### 方式二：Docker 一键运行（内置 Bun + Python + yt-dlp + edge-tts）

```bash
git clone https://github.com/martinx/echolab.git
cd echolab
docker compose up -d
```

打开 **`http://localhost:5175`**，SQLite 数据卷与 TTS 缓存自动持久化，容器可通过 `http://host.docker.internal:11434/v1` 直连宿主机 Ollama。

### Chrome / Arc / Edge 伴侣插件（免 `cookies.txt`、免系统权限、免 `yt-dlp`）

- **Chrome Web Store 安装**：[**EchoLab Companion (`hfelfahdalkblfcpkkgpcgoceanankjl`)**](https://chromewebstore.google.com/detail/hfelfahdalkblfcpkkgpcgoceanankjl) · [插件隐私声明](https://martinx.github.io/echolab/extension-privacy.html)
- **离线 / Docker 一键下载**：在 EchoLab 导入向导直接点 **「下载插件包 (.zip)」**（由本地服务端 `GET /api/extension/download` 实时打包），解压后在 `chrome://extensions/` 加载即可。
- 打开任意 YouTube 视频页面，点浏览器右上角 **EchoLab** 图标 → **「一键发送到 EchoLab」**，直接用当前已登录页面的英文字幕入库 SQLite 并自动跳转开始精听。

### 多模型 AI 隔离与离线学习包分发（`.echolab-pack.json`）

- 所有 AI 解析（地道表达、首句拆解、词条精讲）按 **`模型 + 语言模式 + 切分时长`** 分区存在 SQLite 中，换模型或改切分时长不会覆盖旧模型结果，切回原模型瞬间恢复。
- 默认开启 **后台可抢占异步预热**（进度卡位于左侧栏底部，支持暂停、预热全片与重算）；服务端单槽位抢占确保前台点击 AI 时立刻让出 GPU。
- 至少 1 套模型完成 **100% 全片生成** 后，即可在 **视频素材库（`⌘K`）** 点击 **「导出离线包」** 打包为单个 `.echolab-pack.json`（未完成全片生成的视频自动禁止导出，防止导出半成品）。

### 2. 配置本机 Ollama 模型（零费用、完全本地隐私）

```bash
# 中英双语精讲首选（约 6 GB 内存，速度快、质量高）
ollama pull qwen3.5:9b

# 纯英文母语语感 / Native Rewrite 首选（约 8 GB 内存）
ollama pull gemma3:12b
```

打开页面右上角 **设置（`,`）→ AI 模型**，点击 **「检测本机模型并测试连通」** 即可自动识别并切换模型；也支持在同一面板中填入 DeepSeek / OpenAI / Gemini 等任意 OpenAI 兼容云端 API。

> **针对 Qwen3 / Qwen3.5 模型的内置优化**：本地网关会自动通过 Ollama 原生 `/api/chat` + `think: false` 关闭多余推理耗时，保证结构化精讲 1–3 秒快速返回。

---

## 快捷键一览

| 快捷键 | 功能 |
| :--- | :--- |
| `Space` | 播放 / 暂停 |
| `R` | 重播当前句 |
| `L` | 开关单句循环 |
| `M` | 开关盲听字幕遮罩 |
| `V` | 开始 / 停止录音 |
| `←` / `→` | 上一句 / 下一句 |
| `⌘K` / `Ctrl+K` | 打开视频库 & 一键导入 YouTube |
| `,` | 打开全局系统设置 |

---

## 隐私边界与数据流说明

本地优先学习：你的词本、复习进度与学习记录保留在本机，可选联网服务均清晰标注并可在设置中关闭。

| 功能模块 | 数据处理位置 |
| :--- | :--- |
| 词本、复习进度、切分状态、设置 | 本地浏览器 `localStorage`（导出 JSON 备份自动剔除 API Key、Cookie 路径与代理凭据） |
| 本机 Ollama / 自建 Kokoro 语音 | 你本机或自建的模型服务器 |
| Edge Neural 神经语音 *（可选）* | Microsoft Edge 在线语音合成服务 |
| 在线音标与英英词典 *（可选）* | 第三方词典 API（`dictionaryapi.dev`） |
| YouTube 视频播放 *（导入视频时）* | YouTube 官方播放器（内置 MIT 演练课程无需访问 YouTube） |

- 在 **设置 → 播放与跟读** 中可一键开启 **「严格本地模式」**，集中关闭在线词典与 Microsoft Edge 在线语音。
- 零遥测上报、零账号绑定；公开仓库仅包含原创 MIT 演练课程，不包含第三方受版权保护的完整播客字幕。
- 本项目基于 [MIT License](./LICENSE) 开源。
