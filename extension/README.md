# EchoLab Companion (Chrome / Arc / Edge / Brave Extension)

One-click YouTube transcript importer for **EchoLab** — uses your browser's own already-logged-in YouTube session directly, requiring:

- **Zero** `cookies.txt` export
- **Zero** macOS Full Disk Access or Keychain popups
- **Zero** `yt-dlp` or Python dependencies

## Install (30 Seconds)

1. Open `chrome://extensions/` (works identically in **Arc**, **Edge**, and **Brave**).
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select this `extension/` folder.
4. Pin **EchoLab Companion** to your toolbar.

## Usage

1. Make sure EchoLab is running locally (`bun run dev` or `docker compose up -d` at `http://127.0.0.1:5175`).
2. Open any YouTube video with English captions.
3. Click the **EchoLab** icon in the toolbar → click **一键发送到 EchoLab**.
4. EchoLab imports the transcript into SQLite, slices it, matches idioms, starts background AI preloading, and opens the video automatically.
