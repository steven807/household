# Multi-stage Dockerfile for Household (layer-cached for fast ~10s code rebuilds):
#   - target `core` (default): Lightweight Python-only image (hh-web + PWA + SQLite + CLI + scheduler)
#   - target `full`: Adds Node.js 24 + OpenClaw CLI with minimal cloud-Gemini config

FROM python:3.13-slim@sha256:8ecf205d1da0963036b80808e1d91b2a92c6eb305ecf9e663b5b4934e33d0f1f AS core-base

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    HOUSEHOLD_HOME=/data \
    HOUSEHOLD_WEB_HOST=0.0.0.0 \
    HOUSEHOLD_WEB_PORT=8787 \
    HOUSEHOLD_MEMBERS=Me

WORKDIR /app

# Install third-party Python dependencies BEFORE copying src/ so code & doc edits reuse this layer
COPY pyproject.toml ./
RUN python -c "import subprocess, sys, tomllib; deps = tomllib.load(open('pyproject.toml', 'rb'))['project']['dependencies']; subprocess.check_call([sys.executable, '-m', 'pip', 'install', '--no-cache-dir', 'hatchling', *deps])" \
    && useradd --create-home --uid 1000 household \
    && mkdir -p /data/data /data/exports \
    && chown -R household:household /data


FROM core-base AS core

COPY README.md ./
COPY docs/ ./docs/
COPY src/ ./src/
RUN pip install --no-cache-dir --no-deps --no-build-isolation .

USER household

EXPOSE 8787
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8787/api/health', timeout=3)"

CMD ["hh-web"]


FROM core-base AS full-base

# Install Node.js 24 LTS + OpenClaw CLI BEFORE copying src/ so code edits reuse this layer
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


FROM full-base AS full

COPY README.md ./
COPY docs/ ./docs/
COPY src/ ./src/
RUN pip install --no-cache-dir --no-deps --no-build-isolation .

ENV OPENCLAW_BIN=openclaw \
    NODE_OPTIONS="--max-old-space-size=384"

USER household

EXPOSE 8787
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8787/api/health', timeout=3)"

ENTRYPOINT ["/usr/local/bin/docker-entrypoint-full.sh"]
CMD ["hh-web"]
