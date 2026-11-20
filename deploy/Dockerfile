FROM mcr.microsoft.com/playwright:v1.65.1-noble
WORKDIR /app
ENV PLAYWRIGHT_BROWSERS_PATH=/app/.stria/browsers FFMPEG_PATH=/usr/bin/ffmpeg NODE_ENV=production
COPY package*.json ./
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg python-is-python3 git && rm -rf /var/lib/apt/lists/* && npm ci --include=dev --ignore-scripts --no-audit --no-fund
COPY apps/api apps/api
COPY packages packages
COPY data data
COPY scripts/sync-reputation.py scripts/
COPY apps/web apps/web
COPY tsconfig.json vite.config.ts ./
RUN node node_modules/vite/bin/vite.js build
ARG STRIA_RELEASE
ENV STRIA_RELEASE=${STRIA_RELEASE}
LABEL org.opencontainers.image.revision=${STRIA_RELEASE}
RUN mkdir -p /app/.stria && ln -s /ms-playwright /app/.stria/browsers && chown -R pwuser:pwuser /app/.stria /app/data
USER pwuser
