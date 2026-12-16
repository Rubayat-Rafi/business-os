$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$VenvDir = Join-Path $RepoRoot ".venv-ocr"

$py = Get-Command python -ErrorAction SilentlyContinue
if (-not $py) {
  throw "Python 3.11+ was not found on PATH. Install Python first, then re-run scripts\setup-ocr.ps1."
}

if (-not (Test-Path $VenvDir)) {
  Write-Host "Creating Python virtual environment in .venv-ocr..."
  & $py.Source -m venv $VenvDir
}

$VenvPy = Join-Path $VenvDir "Scripts\python.exe"
& $VenvPy -m pip install --upgrade pip
& $VenvPy -m pip install -r (Join-Path $RepoRoot "requirements-ocr.txt")

Write-Host "Verifying OCR pipeline..."
& $VenvPy (Join-Path $RepoRoot "scripts\ocr_invoices.py") --check
