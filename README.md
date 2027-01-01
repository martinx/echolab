# EchoLab — Local-First Tech Listening & Shadowing Studio

[English](./README.md) | [简体中文](./README.zh-CN.md) | **[Live Landing Page](https://martinx.github.io/echolab/)**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Bun](https://img.shields.io/badge/Runtime-Bun-black.svg)](https://bun.sh)
[![React 19](https://img.shields.io/badge/React-19-61dafb.svg)](https://react.dev)
[![Ollama Compatible](https://img.shields.io/badge/Local%20LLM-Ollama%20%2F%20OpenAI--Compat-7c3aed.svg)](https://ollama.com)

**EchoLab** is a local-first web studio designed for software engineers and technical professionals to sharpen real-world English listening, idiomatic understanding, and spoken fluency directly from YouTube tech podcasts, engineering talks, and system design videos—powered by **local LLMs (Ollama)** or any **OpenAI-compatible API**.

![EchoLab Local LLM Deep-Dive & Auto-Mined Idioms](./docs/assets/ai-deep-dive.png)

<details>
<summary>More Screenshots (3-Column Studio, ⌘K Video Library, Local Ollama Settings)</summary>

| 3-Column Listening Studio | ⌘K Video Library & Import |
| :---: | :---: |
| ![Studio Overview](./docs/assets/studio-overview.png) | ![Video Library](./docs/assets/video-library.png) |

![Local Ollama & AI Settings](./docs/assets/settings-ai.png)

</details>

---

## Key Features

- **1-Input YouTube Auto-Import (`⌘K` Video Library)**
  - Paste any YouTube URL or 11-character video ID to automatically fetch metadata, download English transcripts (`yt-dlp` / official podcast transcripts), infer accent & topic tags, slice into study segments, and index idioms & phrasal verbs.
  - Also supports manual `.vtt` / `.srt` / `[MM:SS]` paste or file upload as a zero-dependency fallback.
- **Configurable Live Study Slicing**
  - Configure slice duration freely (`0.5`–`30` minutes, default `2` minutes) in Settings and re-slice the currently loaded video instantaneously without re-importing.
- **Active Listening & Shadowing Controls**
  - YouTube native discrete speed switching (`0.5x` / `0.75x` / `1.0x` / `1.25x` / `1.5x`), single-sentence loop (`L`), blind-listening subtitle blur mask (`M`) with per-sentence peek, and full-slice playback.
- **Zero-Friction Click-Any-Word & 5-Tab Semantic Inspector**
  - Click any word chip in the active sentence (or drag-select any multi-word phrase) to inspect full-video occurrences and automatically save to customizable wordbook groups.
  - **5 Deep-Learning Tabs**:
    1. **Contexts (`语境`)** — Every occurrence in the video with highlighted matches; click to jump straight to that exact second.
    2. **AI Deep-Dive (`AI精讲`)** — Local Ollama / OpenAI-compatible LLM explains the word *inside its real sentence*: contextual meaning, literal-to-engineering metaphor bridge, connected-speech breakdown, and reusable native alternatives (cached locally for 0ms repeat lookup). Supports **Bilingual (CN/EN)** and **English-Only** thinking modes.
    3. **Meanings (`释义`)** — Multi-part-of-speech English definitions & example sentences with TTS playback.
    4. **Idioms & Collocations (`习语`)** — Related engineering/everyday idioms, real recurring transcript collocations, and clickable synonyms/antonyms.
    5. **Pronunciation & Notes (`听辨`)** — US/UK phonetics, prefix/suffix morphology, connected speech tips (e.g., Flap-T linking), and quick links to YouGlish, Cambridge, and Etymonline.
- **Dual-Mode Speaking Practice: A/B Shadowing + Free-Retell AI Coach**
  - **Shadowing Mode**: Record your voice (`V`), compare Original → Your Voice back-to-back (`A/B`), and inspect word-level speech recognition diff.
  - **Free-Retell AI Coach**: Summarize a slice in your own English and receive clarity scoring, stiff-phrasing fixes, and a **Native Engineer Rewrite** with one-click TTS playback.
- **Auto AI Idiom Mining**
  - Automatically discovers hidden idioms, phrasal verbs, and Silicon Valley slang inside sparse slices using your local LLM and caches them locally.
- **Customizable Wordbook & Context-Cloze SRS Flashcards**
  - Unlimited user-defined groups with color tags, JSON backup/restore, and spaced-repetition flashcards built directly from the video sentences where you met each term.

---

## Architecture

```mermaid
flowchart LR
  YT["YouTube URL / ID or .vtt/.srt"] --> Importer["Local Vite Middleware (/api/import-youtube)"]
  Importer --> Data["Local JSON Datasets (public/data)"]
  Data --> UI["EchoLab React + Vite Studio (localhost:5175)"]
  UI <--> Browser["localStorage (Wordbook, SRS, Progress, AI Cache)"]
  UI <--> Proxy["Local AI Gateway (/api/ai/models & /api/ai/chat)"]
  Proxy <--> Ollama["Local Ollama (qwen3.5:9b / gemma3:12b) or OpenAI-Compat API"]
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

### Chrome / Arc / Edge Companion Extension (`extension/`, Zero `cookies.txt` & Zero `yt-dlp`)

If your proxy IP triggers YouTube sign-in checks or you want 1-click import while browsing YouTube:
1. Open `chrome://extensions/`, enable **Developer mode**, click **Load unpacked**, and choose the `extension/` folder.
2. On any YouTube video tab, click the **EchoLab** toolbar icon → **一键发送到 EchoLab** (uses your logged-in browser tab directly — zero macOS Full Disk Access, zero `cookies.txt`, zero `yt-dlp`).

### Offline Course Packs (`.echolab-pack.json`) & Multi-Model AI Isolation

- Every video's AI analyses (slice idioms, term deep-dives, sentence breakdowns) are persisted in SQLite partitioned by **`model + languageMode + sliceSeconds`** — switching models or slice durations never overwrites earlier model results.
- Background preloading runs at low priority while you listen (configurable in **Settings → AI Model**, auto-yields immediately when you click any manual AI action).
- Click **Export Offline Pack** on any video to share a single `.echolab-pack.json` file; learners without Ollama or internet can import it in 1 click and read all precomputed AI deep-dives offline.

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
