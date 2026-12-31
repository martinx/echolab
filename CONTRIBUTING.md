# Contributing to EchoLab

Thanks for your interest in improving EchoLab!

## Development Setup

```bash
bun install
bun run dev
```

Open `http://localhost:5175` in a Chromium-based browser (Chrome, Edge, Arc, Brave) for full Web Speech API + microphone recording support.

## Quality Checks Before Opening a PR

Please make sure all unit tests, TypeScript checks, and the production build pass:

```bash
bun test
bun run build
```

## Guidelines

- Keep all user data local-first (no telemetry, no hardcoded credentials or personal paths).
- Avoid committing full copyrighted third-party transcripts into `public/data/`.
- Add a focused unit test in `src/utils/*.test.ts` whenever adding parsing, SRS, playback-rate, or AI utility logic.
- Use Conventional Commits (`feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`).
