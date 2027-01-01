# EchoLab — Local-First Tech Listening & Shadowing Studio

[English](./README.md) | [简体中文](./README.zh-CN.md) | **[Live Landing Page](https://martinx.github.io/echolab/)** | **[Chrome Companion Extension](https://chromewebstore.google.com/detail/hfelfahdalkblfcpkkgpcgoceanankjl)**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Bun](https://img.shields.io/badge/Runtime-Bun%20%2B%20SQLite-black.svg)](https://bun.sh)
[![Chrome Extension](https://img.shields.io/badge/Chrome%20Extension-EchoLab%20Companion-4285F4.svg)](https://chromewebstore.google.com/detail/hfelfahdalkblfcpkkgpcgoceanankjl)
[![Docker](https://img.shields.io/badge/Docker-Compose%20Ready-2496ED.svg)](./docker-compose.yml)
[![Ollama Compatible](https://img.shields.io/badge/Local%20LLM-Ollama%20%2F%20OpenAI--Compat-7c3aed.svg)](https://ollama.com)

**EchoLab** is a local-first web studio designed for software engineers and technical professionals to sharpen real-world English listening, idiomatic understanding, and spoken fluency directly from YouTube tech podcasts, engineering talks, and interviews—powered by **Bun native SQLite**, a **Chrome/Arc/Edge Companion Extension**, and **local LLMs (Ollama)** or any **OpenAI-compatible API**.

![EchoLab Studio featuring Dario Amodei TIME 2026 Interview & Local qwen3.5:9b Deep-Dive](./docs/assets/ai-deep-dive-v2.png)

<details>
<summary>More Screenshots (3-Column Studio, ⌘K Video Library, Local Ollama Settings)</summary>

| 3-Column Listening Studio | ⌘K Video Library & Import |
| :---: | :---: |
| ![Studio Overview](./docs/assets/studio-overview-v2.png) | ![Video Library](./docs/assets/video-library-v2.png) |

![Local Ollama & AI Settings](./docs/assets/settings-ai-v2.png)

</details>

---

## Key Features

- **Chrome / Arc / Edge Companion Extension + 1-Input Auto-Import (`⌘K` Video Library)**
  - Install [**EchoLab Companion**](https://chromewebstore.google.com/detail/hfelfahdalkblfcpkkgpcgoceanankjl) from the Chrome Web Store (or click **Download `.zip`** right inside EchoLab's import wizard via `GET /api/extension/download`) to 1-click send any logged-in YouTube video's title, chapters, and millisecond-accurate English captions straight to local SQLite—**zero `cookies.txt`, zero `yt-dlp`, zero OS disk permissions**.
  - Also supports direct URL/ID auto-import, YouTube native 2-line "Show transcript" copy-paste, and `.vtt` / `.srt` file upload, with automatic HTML entity & speaker-chevron (`&gt;&gt;`) cleanup.
- **Bun Native SQLite Persistence, Multi-Model AI Isolation & Complete Offline Course Packs**
  - All videos and AI analyses (slice expressions, lead-sentence breakdowns, term deep-dives) are persisted in **`data/echolab.db`** partitioned by **`model + languageMode + sliceSeconds`**—switching between `qwen3.5:9b`, `gemma3:12b`, or cloud APIs never overwrites previous results.
  - Export 100%-completed videos from the Video Library as single **`.echolab-pack.json`** files (partial packs are safely blocked from export) so learners without GPUs or internet can import and study offline in 1 click.
- **Preemptible Background Preloader + Auto-Loading Sentence Spotlight**
  - Compact left-sidebar footer card tracks live slice/word progress and preheats upcoming slices asynchronously while you listen. Server-side single-slot GPU preemption + abortable streaming (`num_predict` capped) guarantee foreground clicks never wait behind background jobs.
  - In **Follow Subtitle (`跟随字幕`)** mode, the right-hand **Sentence Spotlight** automatically loads cached or live streaming sentence breakdowns (paraphrase, syntax chunks, connected-speech traps) with zero extra clicks.
- **Persistent Neural Edge-TTS Daemon + Hybrid Human Dictionary Audio**
  - Single words prefer real human dictionary audio; phrases & sentences play in `<1s` via a persistent async `edge-tts` daemon (zero cold-start), with self-hosted Kokoro TTS and browser speech fallbacks.
- **Zero-Friction Click-Any-Word & 5-Tab Semantic Inspector**
  - Click any word chip in the active sentence (or drag-select any multi-word phrase) to inspect full-video occurrences and save to unlimited custom wordbook groups.
  - **5 Deep-Learning Tabs**: **Contexts (`语境`)**, **AI Deep-Dive (`AI精讲`, SSE streaming)**, **Meanings (`释义`)**, **Idioms & Collocations (`习语`)**, and **Pronunciation & Notes (`听辨`)**.
- **Dual-Mode Speaking Practice & Context-Cloze SRS Flashcards**
  - **A/B Shadowing (`V`)**: Record and compare Original → Your Voice back-to-back with word-level speech diff.
  - **Free-Retell AI Coach**: Summarize a slice in your own English for clarity scoring, stiff-phrasing fixes, and a **Native Engineer Rewrite** with TTS playback.
  - **Smart Single-Row Video Library & SRS Flashcards**: Dynamic full-width single-row accent/topic filters ranked by recency + usage frequency, safe 2-step video deletion, and spaced-repetition flashcards linked directly to original video timestamps.

---

## Architecture

```mermaid
flowchart LR
  Ext["Chrome Companion Extension (hfelfahdalkblfcpkkgpcgoceanankjl)"] --> API["Bun API Server (server/index.ts)"]
  YT["YouTube URL / ID or .vtt/.srt"] --> API
  API <--> DB["Bun Native SQLite (data/echolab.db)"]
  API <--> UI["EchoLab React 19 Studio (localhost:5175)"]
  API <--> TTS["Persistent Edge-TTS Daemon / Kokoro"]
  API <--> LLM["Local Ollama (qwen3.5:9b / gemma3:12b) or OpenAI-Compat API"]
  DB <--> Pack[".echolab-pack.json Offline Course Packs"]
```

---

## Quick Start

### Prerequisites

- **Required (instant start with built-in MIT Interactive Demo)**: [Bun](https://bun.sh) (`>= 1.1`)
- *(Optional, for YouTube 1-click auto-import)* Python 3 + `yt-dlp` (`brew install yt-dlp` on macOS, or `pip install yt-dlp` / `uvx yt-dlp` on Linux & Windows WSL). Manual `.vtt` / `.srt` paste works with zero Python dependencies.
- *(Optional, for local AI coach)* [Ollama](https://ollama.com)
- *(Optional, for Microsoft Edge Neural TTS)* `edge-tts` (`pip install edge-tts` or `uvx edge-tts`); falls back to local browser speech or self-hosted Kokoro TTS automatically.

> Open **Settings (`,`) → Backup & Health** anytime to inspect live environment diagnostics (`✓` / `○`) for Python, `yt-dlp`, `edge-tts`, and Ollama.

### 1. Run Locally (Recommended on Apple Silicon / Desktop)

```bash
git clone https://github.com/martinx/echolab.git
cd echolab
bun install
bun run dev
```

Open **`http://127.0.0.1:5175`** in Chrome / Edge / Arc / Brave. EchoLab uses Bun's built-in **SQLite** (`data/echolab.db`, zero external DB setup) to store imported videos and multi-model AI bundles, and automatically ships an original MIT Demo with pre-computed offline AI analyses.

### Option B: One-Command Docker Launch (Includes Bun + Python + yt-dlp + edge-tts)

```bash
git clone https://github.com/martinx/echolab.git
cd echolab
docker compose up -d
```

Open **`http://localhost:5175`**. SQLite data (`echolab_data`) and TTS audio cache (`echolab_cache`) persist automatically across restarts, and the container connects to host Ollama via `http://host.docker.internal:11434/v1`.

### Chrome / Arc / Edge Companion Extension (Zero `cookies.txt` & Zero `yt-dlp`)

- **Chrome Web Store**: [**EchoLab Companion (`hfelfahdalkblfcpkkgpcgoceanankjl`)**](https://chromewebstore.google.com/detail/hfelfahdalkblfcpkkgpcgoceanankjl) · [Privacy Policy](https://martinx.github.io/echolab/extension-privacy.html)
- **Offline / Docker 1-Click Download**: Click **Download `.zip`** inside EchoLab's import wizard (served directly from `GET /api/extension/download`), unzip `echolab-companion/`, and load unpacked at `chrome://extensions/`.
- On any YouTube video tab, click the **EchoLab** toolbar icon → **一键发送到 EchoLab** to import title, chapters, and millisecond-accurate English captions straight into local SQLite.

### Offline Course Packs (`.echolab-pack.json`) & Multi-Model AI Isolation

- Every video's AI analyses (slice idioms, lead sentences, term deep-dives) are persisted in SQLite partitioned by **`model + languageMode + sliceSeconds`** — switching models or slice durations never overwrites earlier model results.
- Background preloading runs at low priority in the left-sidebar footer card (configurable in **Settings → AI Model**, with server-side GPU preemption so manual AI clicks never stall).
- Once at least one model finishes 100% of a video's slices, click **Export Offline Pack (`导出离线包`)** inside the **Video Library (`⌘K`)** to share a complete `.echolab-pack.json` file (partial videos are blocked from export to guarantee completeness).

### 2. Enable Local AI Coach with Ollama (Free & Private)

Pull a fast local model suited to your machine:

```bash
# Best all-rounder for bilingual (EN/CN) deep-dives (~6 GB RAM)
ollama pull qwen3.5:9b

# Best pure-English native phrasing & rewrite (~8 GB RAM)
ollama pull gemma3:12b
```

Then open **Settings (`,`) → AI Model**, click **Detect Local Models & Test**, and choose your preferred model and language mode (**Bilingual** or **English-Only**). You can also switch to any **OpenAI-compatible cloud API** (DeepSeek, OpenAI, Gemini, OpenRouter, etc.) in the same panel.

> **Note on Qwen3 / Qwen3.5 models**: EchoLab automatically routes local Ollama Qwen3/Qwen3.5 requests through Ollama's native `/api/chat` with `think: false` so structured JSON responses return in 1–3 seconds.

---

## Keyboard Shortcuts

| Key | Action |
| :--- | :--- |
| `Space` | Play / Pause |
| `R` | Replay current sentence |
| `L` | Toggle single-sentence loop |
| `M` | Toggle blind-listening subtitle mask |
| `V` | Start / Stop voice recording |
| `←` / `→` | Previous / Next sentence |
| `⌘K` / `Ctrl+K` | Open Video Library & 1-click YouTube importer |
| `,` | Open Global Settings |

---

## Privacy & Data Flow Transparency

Local-first learning. Your study data stays on your device. Optional online services are clearly identified and configurable.

| Feature | Where Data Is Processed |
| :--- | :--- |
| Wordbook, SRS schedule, slice progress, settings | Local browser `localStorage` (exported JSON backups automatically strip API keys, cookie paths, and proxy credentials) |
| Local AI Coach (`Ollama`) / Local `Kokoro` TTS | Your local machine or self-hosted model endpoint |
| Edge Neural TTS *(optional)* | Microsoft Edge online speech synthesis service |
| Dictionary IPA & definitions *(optional)* | Third-party dictionary API (`dictionaryapi.dev`) |
| YouTube video player *(for imported videos)* | YouTube official IFrame (the built-in MIT Demo requires no YouTube network access) |

- Enable **Settings → Strict Local Mode** to centrally disable online dictionary lookups and Microsoft Edge online TTS.
- Zero telemetry, zero cloud accounts, and zero third-party copyrighted transcripts bundled in this repository (only an original MIT-licensed demo lesson is included).

---

## Development & Testing

```bash
bun test                                          # Run TypeScript unit & regression tests
python3 -m unittest discover -s scripts -p "test_*.py"  # Run Python catalog & subtitle tests
bun run build                                     # TypeScript typecheck + production Vite bundle
```

---

## License

Licensed under the [MIT License](./LICENSE).
