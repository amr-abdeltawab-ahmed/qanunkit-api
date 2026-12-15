#!/usr/bin/env sh
# Regenerates test/fixtures/docs/* inside a throwaway container (no host Python packages needed).
set -eu
cd "$(dirname "$0")/.."
mkdir -p test/fixtures/docs
docker run --rm \
  --user "$(id -u):$(id -g)" -e HOME=/tmp \
  -v "$PWD/scripts/fixtures.py:/fixtures.py:ro" \
  -v "$PWD/test/fixtures/docs:/out" \
  "$(docker build -q - <<'DOCKERFILE'
FROM python:3.12-slim-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends fonts-dejavu-core libraqm0 \
 && rm -rf /var/lib/apt/lists/* \
 && pip install --no-cache-dir reportlab==4.2.5 pillow==11.0.0 img2pdf==0.5.1 python-docx==1.1.2 arabic-reshaper==3.0.0 python-bidi==0.6.3 fonttools==4.55.0
DOCKERFILE
)" python /fixtures.py
