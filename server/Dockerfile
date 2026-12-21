# Étape de build : compilation TypeScript et dépendances natives
FROM node:22-bookworm AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

# Image finale : Node + ffmpeg + go2rtc (build Linux)
FROM node:22-bookworm-slim
ARG TARGETARCH
ARG GO2RTC_VERSION=v1.11.0
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates curl tini \
  && rm -rf /var/lib/apt/lists/* \
  && curl -fsSL -o /usr/local/bin/go2rtc "https://github.com/AlexxIT/go2rtc/releases/download/${GO2RTC_VERSION}/go2rtc_linux_${TARGETARCH}" \
  && chmod +x /usr/local/bin/go2rtc

WORKDIR /app/server
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY models ./models

ENV NODE_ENV=production \
  HOST=127.0.0.1 \
  PORT=4000 \
  VIGICORE_DATA_DIR=/data \
  VIGICORE_MODEL_PATH=/app/server/models/yolo11s.onnx \
  GO2RTC_PATH=/usr/local/bin/go2rtc \
  FFMPEG_PATH=ffmpeg

VOLUME ["/data"]
# tini transmet les signaux et récupère les processus ffmpeg/go2rtc arrêtés
ENTRYPOINT ["tini", "--"]
CMD ["node", "dist/index.js"]
