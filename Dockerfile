FROM oven/bun:1-slim AS builder
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY index.html tsconfig.json vite.config.ts ./
COPY src ./src
COPY lexicon ./lexicon
COPY public ./public
RUN bun run build

FROM oven/bun:1-slim AS runtime
WORKDIR /app

# Install Python 3 + optional yt-dlp & edge-tts for 1-click YouTube import & persistent neural TTS daemon
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    python3-pip \
    ca-certificates \
    curl \
  && pip3 install --no-cache-dir --break-system-packages yt-dlp edge-tts \
  && rm -rf /var/lib/apt/lists/*

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production
COPY --from=builder /app/dist ./dist
COPY server ./server
COPY src/types.ts ./src/types.ts
COPY src/utils/lexiconValidator.ts ./src/utils/lexiconValidator.ts
COPY scripts ./scripts
COPY lexicon ./lexicon
COPY public ./public

RUN mkdir -p /app/data /app/.cache/tts

ENV ECHOLAB_HOST=0.0.0.0
ENV ECHOLAB_PORT=5175
ENV ECHOLAB_DB_PATH=/app/data/echolab.db
ENV ECHOLAB_SERVE_DIST=1

EXPOSE 5175

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -fsS http://127.0.0.1:5175/api/health || exit 1

CMD ["bun", "server/index.ts"]
