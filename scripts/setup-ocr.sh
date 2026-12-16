#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VENV_DIR="${BUSINESSOS_OCR_VENV:-$REPO_ROOT/.venv-ocr}"
REQ_FILE="$REPO_ROOT/requirements-ocr.txt"

if [[ "${1:-}" == "--fast" ]]; then
  REQ_FILE="$REPO_ROOT/requirements-ocr-fast.txt"
fi

if [[ ! -d "$VENV_DIR" ]]; then
  python3 -m venv "$VENV_DIR"
fi

"$VENV_DIR/bin/python" -m pip install --upgrade pip
"$VENV_DIR/bin/python" -m pip install --no-cache-dir -r "$REQ_FILE"
"$VENV_DIR/bin/python" "$REPO_ROOT/scripts/ocr_invoices.py" --check
