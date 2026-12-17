# Multi-stage Dockerfile for Household:
#   - target `core` (default): Lightweight Python-only image (hh-web + PWA + SQLite + CLI + scheduler)
#   - target `full`: Adds Node.js 24 + OpenClaw CLI with minimal cloud-Gemini config

FROM python:3.13-slim AS core

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    HOUSEHOLD_HOME=/data \
    HOUSEHOLD_WEB_HOST=0.0.0.0 \
    HOUSEHOLD_WEB_PORT=8787 \
    HOUSEHOLD_MEMBERS=Me

WORKDIR /app

COPY pyproject.toml README.md ./
COPY src/ ./src/

RUN pip install --no-cache-dir . \
    && useradd --create-home --uid 1000 household \
    && mkdir -p /data/data /data/exports \
    && chown -R household:household /data

USER household

EXPOSE 8787
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8787/api/health', timeout=3)"

CMD ["hh-web"]


FROM core AS full

USER root

# Install Node.js 24 LTS + OpenClaw CLI (minimal footprint; inference runs in cloud via Gemini)
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl gnupg \
    && curl -fsSL https://deb.nodesource.com/setup_24.x | bash - \
    && apt-get install -y --no-install-recommends nodejs \
    && npm install -g openclaw \
    && npm cache clean --force \
    && apt-get purge -y --auto-remove gnupg \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /home/household/.openclaw \
    && chown -R household:household /home/household/.openclaw

COPY deploy/docker-entrypoint-full.sh /usr/local/bin/docker-entrypoint-full.sh
RUN chmod +x /usr/local/bin/docker-entrypoint-full.sh

ENV OPENCLAW_BIN=/usr/local/bin/openclaw \
    NODE_OPTIONS="--max-old-space-size=384"

USER household

ENTRYPOINT ["/usr/local/bin/docker-entrypoint-full.sh"]
CMD ["hh-web"]
