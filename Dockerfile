# Lightweight container for Household Core (hh-web + PWA + SQLite + CLI)
# No Node.js required at runtime (the compiled PWA bundle is included in src/).

FROM python:3.13-slim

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
