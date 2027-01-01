# EchoLab — 本地优先的英语精听与跟读 AI 工作台

[English](./README.md) | [简体中文](./README.zh-CN.md) | **[产品主页 Landing Page](https://martinx.github.io/echolab/)**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Bun](https://img.shields.io/badge/Runtime-Bun-black.svg)](https://bun.sh)
[![React 19](https://img.shields.io/badge/React-19-61dafb.svg)](https://react.dev)
[![Ollama Compatible](https://img.shields.io/badge/Local%20LLM-Ollama%20%2F%20OpenAI--Compat-7c3aed.svg)](https://ollama.com)

**EchoLab** 是一款完全本地运行的英语精听、习语积累与口语跟读工作台，专为开发者与技术从业者打造：支持直接导入 YouTube 技术播客与工程演讲，结合 **本机 Ollama 大模型**（或任意 OpenAI 兼容 API），把“听不懂连读、背不住习语、说不出地道表达”拆解成高效闭环。

![EchoLab 本机 AI 原句精讲与自动挖习语](./docs/assets/ai-deep-dive.png)

<details>
<summary>展开查看更多实景截图（三栏工作台、⌘K 视频库、本机 Ollama 设置）</summary>

| 三栏精听工作台 | ⌘K 视频素材库 |
| :---: | :---: |
| ![Studio Overview](./docs/assets/studio-overview.png) | ![Video Library](./docs/assets/video-library.png) |

![本机 Ollama 与 AI 模型设置](./docs/assets/settings-ai.png)

</details>

---

## 核心功能

- **一键导入 YouTube 视频（`⌘K` 视频素材库）**
  - 只需粘贴 YouTube 链接或 11 位视频 ID，自动拉取标题/演讲者/英文字幕、识别口音与技术标签、按设定时长切分并索引高频习语。
  - 同时支持手动粘贴或上传 `.vtt` / `.srt` / `[MM:SS]` 字幕作为离线兜底。
- **实时可调精听切分时长**
  - 在「设置」中自由调整切分分钟数（`0.5`–`30` 分钟，默认 `2` 分钟），立即对当前视频实时重新切分，无需重新导入。
- **专为精听打磨的播放控制**
  - 严格对齐 YouTube 原生离散倍速（`0.5x / 0.75x / 1.0x / 1.25x / 1.5x`）、单句循环（`L`）、盲听字幕模糊遮罩（`M`）与单句偷看、整段连播。
- **点词一键入本 + 5-Tab 深度语义面板**
  - 点击当前句下方任意单词按钮（或在字幕中划选多词短语），自动关联全片出现语境并加入自定义词本分类。
  - **5 个深度学习 Tab**：
    1. **语境**：全片所有出现句高亮展示，点击直跳对应秒数原声。
    2. **AI 精讲**：本机 Ollama / 云端模型结合**当前原句与上下文**精讲该词——包含地道语境义、本义→工程义画面联想桥梁、本句连读/习语顺带拆解、同场景地道替换句（本地缓存，二次查看 0ms 秒开），支持 **中英双语** 与 **纯英文直觉（English Only）** 双模式。
    3. **释义**：全词性英英释义与原版例句朗读。
    4. **习语**：相关高频习语、本片真实高频语块搭配、可点击跳转的近义/反义词集群。
    5. **听辨**：美音/英音音标发音、词根词缀拆解、连读/闪音提示，以及 YouGlish / 剑桥双解 / Etymonline 一键外链。
- **双模式口语训练：跟读 AB 对比 + 自由复述 AI 教练**
  - **跟读 AB 对比**：按 `V` 录音，支持原声→自录自动衔接对比与逐词清晰度 Diff。
  - **自由复述 AI 教练**：听完切分后用自己的英语复述要点，本机模型给出自然度评分、中式表达修正对照，以及保留原意的 **Native Rewrite（带一键朗读范例）**。
- **稀疏切分自动 AI 挖掘隐藏习语**
  - 切入静态习语较少的片段时，自动由本机模型挖掘本段隐藏习语、动词短语和口语黑话并缓存展示。
- **自由词本分类 + 语境挖空 SRS 闪卡复习**
  - 词本分类完全自定义不设上限，支持完整 JSON 备份与恢复；复习闪卡直接关联原视频真实原句与原声跳转。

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

### Chrome / Arc / Edge 伴侣插件（`extension/`，免 `cookies.txt`、免系统权限、免 `yt-dlp`）

如果当前代理节点被 YouTube 要求登录验证，或希望刷 YouTube 时一键直传：
1. 在浏览器打开 `chrome://extensions/` → 开启右上角「开发者模式」→ 点「加载已解压的扩展程序」→ 选择项目内的 `extension/` 目录；
2. 打开任意 YouTube 视频页面，点浏览器右上角 **EchoLab** 图标 → **「一键发送到 EchoLab」**，直接用当前已登录页面的英文字幕入库 SQLite 并自动跳转开始精听。

### 多模型 AI 隔离与离线学习包分发（`.echolab-pack.json`）

- 所有 AI 解析（隐藏习语、词条精讲、整句拆解）按 **`模型 + 语言模式 + 切分时长`** 分区存在 SQLite 中，换模型或改切分时长不会覆盖旧模型结果，切回模型 1 瞬间恢复。
- 默认开启 **后台可抢占异步预热**（可在「设置 → AI 模型」关闭回退手工点击），支持暂停、预热全片与重算当前配置；前台手工点击 AI 时后台自动让出 GPU。
- 点击任意视频的 **「导出离线包」** 可打包为单个 `.echolab-pack.json`，没有 Ollama 甚至离线环境的用户一键导入即可直接查看全部预置 AI 解析。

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
