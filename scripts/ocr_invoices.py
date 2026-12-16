"""Hybrid PDF and image OCR extractor for scanned invoices and thermal receipts.

Routes narrow thermal receipt/BOL strips to RapidOCR (with spatial row grouping)
and full-width invoice pages to Docling (full-page OCR + table structure),
ignoring corrupted embedded PDF text layers.

Supports:
1. Batch folder extraction (`ocr_invoices.py <input_dir>`)
2. Single-file JSON extraction (`ocr_invoices.py --single-file <path>`)
3. Persistent NDJSON stdio worker mode (`ocr_invoices.py --serve`) for BusinessOS
"""

from __future__ import annotations

import argparse
import concurrent.futures
import contextlib
import json
import os
import re
import sys
import tempfile
import time
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

import pymupdf
from PIL import Image, ImageOps, ImageSequence

IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".tif", ".tiff", ".bmp", ".webp", ".gif"}
SUPPORTED_EXTENSIONS = {".pdf"} | IMAGE_EXTENSIONS

_WORKER_RAPID: Any = None
_WORKER_DOCLING: Any = None
_WORKER_DOCLING_ARTIFACTS: str | None = None
_WORKER_DPI: int = 250
_WORKER_THREADS: int = 4


@dataclass(slots=True)
class PageOCRRecord:
    """Single-page OCR extraction output."""

    file: str
    rel_path: str
    page_num: int
    total_pages: int
    width_pt: float
    height_pt: float
    engine: str
    char_count: int
    confidence: float | None
    elapsed_sec: float
    text: str
    error: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def is_narrow_receipt_page(width_pt: float, height_pt: float) -> bool:
    """Detect tall narrow thermal receipt strips where table layout parsers scramble rows."""
    return width_pt < 380.0 and height_pt > width_pt * 1.8


def page_needs_ocr(page: pymupdf.Page) -> tuple[bool, str]:
    """Return (needs_ocr, native_text); forces OCR whenever a large scan image covers the page."""
    native_text = page.get_text("text").strip()
    rect = page.rect
    page_area = max(1.0, float(rect.width * rect.height))

    max_img_coverage = 0.0
    for info in page.get_image_info(xrefs=False):
        bbox = info.get("bbox")
        if not bbox or len(bbox) != 4:
            continue
        x0 = max(float(rect.x0), float(bbox[0]))
        y0 = max(float(rect.y0), float(bbox[1]))
        x1 = min(float(rect.x1), float(bbox[2]))
        y1 = min(float(rect.y1), float(bbox[3]))
        if x1 > x0 and y1 > y0:
            coverage = ((x1 - x0) * (y1 - y0)) / page_area
            if coverage > max_img_coverage:
                max_img_coverage = coverage

    if max_img_coverage >= 0.35:
        return True, native_text

    letters = sum(1 for ch in native_text if ("A" <= ch <= "Z") or ("a" <= ch <= "z"))
    words = re.findall(r"[A-Za-z]{2,}", native_text)
    damaged = len(re.findall(r"[~_¦]", native_text))
    good_digital_text = (
        letters >= 25 and len(words) > 5 and damaged < (len(words) / 4.0)
    )
    return (not good_digital_text), native_text


def group_boxes_into_rows(
    boxes: list[Any], txts: list[str], col_sep: str = "  |  "
) -> str:
    """Reconstruct visual left-to-right lines from RapidOCR bounding polygons."""
    items: list[dict[str, float | str]] = []
    for box, txt in zip(boxes, txts):
        clean = txt.strip()
        if not clean:
            continue
        xs = [float(pt[0]) for pt in box]
        ys = [float(pt[1]) for pt in box]
        x0, x1 = min(xs), max(xs)
        y0, y1 = min(ys), max(ys)
        items.append(
            {
                "text": clean,
                "x0": x0,
                "x1": x1,
                "y0": y0,
                "y1": y1,
                "ymid": (y0 + y1) / 2.0,
                "h": max(1.0, y1 - y0),
            }
        )

    if not items:
        return ""

    items.sort(key=lambda it: (float(it["ymid"]), float(it["x0"])))
    rows: list[list[dict[str, float | str]]] = []
    row_ymids: list[float] = []
    row_heights: list[float] = []

    for it in items:
        placed = False
        for idx in range(len(rows) - 1, -1, -1):
            tol = 0.55 * min(float(it["h"]), row_heights[idx])
            if abs(float(it["ymid"]) - row_ymids[idx]) <= tol:
                rows[idx].append(it)
                n = len(rows[idx])
                row_ymids[idx] = (row_ymids[idx] * (n - 1) + float(it["ymid"])) / n
                row_heights[idx] = (row_heights[idx] * (n - 1) + float(it["h"])) / n
                placed = True
                break
        if not placed:
            rows.append([it])
            row_ymids.append(float(it["ymid"]))
            row_heights.append(float(it["h"]))

    lines: list[str] = []
    for row in rows:
        row.sort(key=lambda it: float(it["x0"]))
        parts = [str(row[0]["text"])]
        prev = row[0]
        for cur in row[1:]:
            gap = float(cur["x0"]) - float(prev["x1"])
            ref_h = max(float(prev["h"]), float(cur["h"]))
            parts.append(col_sep if gap > 1.8 * ref_h else " ")
            parts.append(str(cur["text"]))
            prev = cur
        lines.append("".join(parts))
    return "\n".join(lines)


def _ensure_rapid(threads: int = 4) -> Any:
    """Lazily initialize RapidOCR once per process."""
    global _WORKER_RAPID
    if _WORKER_RAPID is None:
        os.environ.setdefault("OMP_NUM_THREADS", str(threads))
        os.environ.setdefault("MKL_NUM_THREADS", str(threads))
        from rapidocr import RapidOCR

        _WORKER_RAPID = RapidOCR()
    return _WORKER_RAPID


def _ensure_docling(artifacts_dir: str | None = None, threads: int = 4) -> Any:
    """Lazily initialize Docling DocumentConverter once per process."""
    global _WORKER_DOCLING, _WORKER_DOCLING_ARTIFACTS
    if _WORKER_DOCLING is not None:
        return _WORKER_DOCLING

    import torch

    torch.set_num_threads(threads)
    from docling.datamodel.accelerator_options import AcceleratorOptions
    from docling.datamodel.base_models import InputFormat
    from docling.datamodel.pipeline_options import (
        OcrMode,
        PdfPipelineOptions,
        RapidOcrOptions,
    )
    from docling.document_converter import DocumentConverter, PdfFormatOption

    art_str = artifacts_dir or _WORKER_DOCLING_ARTIFACTS
    art_path = Path(art_str) if art_str else None
    if art_path and not art_path.exists():
        art_path = None
    if art_path is not None:
        os.environ.setdefault("HF_HUB_OFFLINE", "1")

    pipeline_options = PdfPipelineOptions(
        artifacts_path=art_path,
        accelerator_options=AcceleratorOptions(num_threads=threads),
        do_ocr=True,
        do_table_structure=True,
        ocr_options=RapidOcrOptions(
            mode=OcrMode.FULL_PAGE,
            replace_broken_text_layer=True,
        ),
    )
    _WORKER_DOCLING = DocumentConverter(
        format_options={
            InputFormat.PDF: PdfFormatOption(pipeline_options=pipeline_options)
        }
    )
    return _WORKER_DOCLING


def _init_worker(
    mode: str,
    dpi: int,
    artifacts_dir: str | None,
    threads_per_worker: int,
) -> None:
    """Load OCR models once per worker process."""
    global _WORKER_DPI, _WORKER_DOCLING_ARTIFACTS, _WORKER_THREADS
    _WORKER_DPI = dpi
    _WORKER_DOCLING_ARTIFACTS = artifacts_dir
    _WORKER_THREADS = threads_per_worker
    os.environ["OMP_NUM_THREADS"] = str(threads_per_worker)
    os.environ["MKL_NUM_THREADS"] = str(threads_per_worker)

    _ensure_rapid(threads_per_worker)
    if mode in ("hybrid", "docling"):
        _ensure_docling(artifacts_dir, threads_per_worker)


def _ocr_image_rapid(img: Image.Image) -> tuple[str, float | None]:
    """Run RapidOCR on an RGB PIL image and group boxes into rows."""
    rapid = _ensure_rapid(_WORKER_THREADS)
    res = rapid(img)
    boxes = list(res.boxes) if res and getattr(res, "boxes", None) is not None else []
    txts = list(res.txts) if res and getattr(res, "txts", None) is not None else []
    scores = list(res.scores) if res and getattr(res, "scores", None) is not None else []
    if not txts:
        return "", None
    text = group_boxes_into_rows(boxes, txts) if boxes else "\n".join(txts)
    conf = round(sum(float(s) for s in scores) / len(scores), 4) if scores else None
    return text, conf


def _cap_image_dim(img: Image.Image, max_dim: int = 3600) -> Image.Image:
    """Downscale overly large photos/scans to prevent excessive memory use."""
    longest = max(img.size)
    if longest > max_dim:
        scale = max_dim / longest
        return img.resize(
            (max(1, int(img.width * scale)), max(1, int(img.height * scale))),
            Image.Resampling.LANCZOS,
        )
    return img


def _render_pdf_page_image(page: pymupdf.Page, dpi: int) -> Image.Image:
    """Render a PyMuPDF page to an RGB PIL image with sensible dimension bounds."""
    pix = page.get_pixmap(dpi=dpi, alpha=False)
    img = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
    return _cap_image_dim(img)


def _run_docling_subset(
    src_pdf: Path,
    page_indices_0: list[int],
    artifacts_dir: str | None = None,
) -> dict[int, str]:
    """Extract per-page Markdown via Docling on a subset of 0-based page indices."""
    docling_conv = _ensure_docling(artifacts_dir, _WORKER_THREADS)
    with tempfile.NamedTemporaryFile(suffix=".pdf", delete=False) as tmp:
        tmp_path = Path(tmp.name)
    try:
        with pymupdf.open(src_pdf) as src, pymupdf.open() as sub:
            for idx in page_indices_0:
                sub.insert_pdf(src, from_page=idx, to_page=idx)
            sub.save(tmp_path)
        conv = docling_conv.convert(tmp_path)
        out: dict[int, str] = {}
        for local_1based, orig_0based in enumerate(page_indices_0, start=1):
            md = conv.document.export_to_markdown(
                page_no=local_1based, image_placeholder=""
            )
            out[orig_0based] = md.strip()
        return out
    finally:
        tmp_path.unlink(missing_ok=True)


def read_single_document(
    file_path: Path,
    mode: str = "hybrid",
    dpi: int = 250,
    max_pages: int | None = None,
    artifacts_dir: str | None = None,
    batch_size: int = 6,
) -> dict[str, Any]:
    """Read one PDF or image file into a DocumentReading-compatible payload."""
    suffix = file_path.suffix.lower()

    if suffix in IMAGE_EXTENSIONS:
        page_readings: list[dict[str, Any]] = []
        warnings: list[str] = []
        confs: list[int] = []
        with Image.open(file_path) as raw:
            for frame_idx, frame in enumerate(ImageSequence.Iterator(raw), start=1):
                if max_pages is not None and frame_idx > max_pages:
                    break
                rgb = _cap_image_dim(ImageOps.exif_transpose(frame).convert("RGB"))
                text, conf = _ocr_image_rapid(rgb)
                conf_pct = int(round(conf * 100)) if conf is not None else None
                if conf_pct is not None:
                    confs.append(conf_pct)
                    if conf_pct < 70:
                        warnings.append(
                            f"Page {frame_idx}. Parts of this picture were hard to read. Check each value against the picture."
                            if len(page_readings) > 0
                            else "Parts of this picture were hard to read. Check each value against the picture, or retake it straight on in good light."
                        )
                page_readings.append(
                    {
                        "page": frame_idx,
                        "text": text,
                        "method": "image_ocr",
                        "confidence": conf_pct,
                        "engine": "rapidocr_rows",
                    }
                )
        joined = "\n\f\n".join(p["text"] for p in page_readings).strip()
        has_letters = any(("A" <= ch <= "Z") or ("a" <= ch <= "z") for ch in joined)
        overall_conf = round(sum(confs) / len(confs)) if confs else None
        if not has_letters:
            warnings = [
                "No text was found in this picture. Enter the values by hand."
            ]
        return {
            "ok": True,
            "method": "image_ocr" if has_letters else "unreadable",
            "text": joined,
            "pages": len(page_readings),
            "ocrConfidence": overall_conf,
            "warnings": warnings,
            "pageReadings": page_readings,
        }

    if suffix != ".pdf":
        return {
            "ok": False,
            "method": "unreadable",
            "text": "",
            "pages": 0,
            "ocrConfidence": None,
            "warnings": ["Unsupported file type for Python OCR."],
            "pageReadings": [],
        }

    with pymupdf.open(file_path) as doc:
        total_pages = len(doc)
        limit = min(total_pages, max_pages) if max_pages else total_pages

        digital_texts: dict[int, str] = {}
        rapid_indices: list[int] = []
        docling_indices: list[int] = []

        for idx in range(limit):
            page = doc[idx]
            needs_ocr, native_text = page_needs_ocr(page)
            if not needs_ocr and mode != "force_ocr":
                digital_texts[idx] = native_text
                continue
            w = float(page.rect.width)
            h = float(page.rect.height)
            if mode == "rapidocr" or is_narrow_receipt_page(w, h):
                rapid_indices.append(idx)
            else:
                docling_indices.append(idx)

        docling_texts: dict[int, str] = {}
        docling_failed = False
        if docling_indices:
            for start in range(0, len(docling_indices), batch_size):
                chunk = docling_indices[start : start + batch_size]
                try:
                    docling_texts.update(
                        _run_docling_subset(file_path, chunk, artifacts_dir=artifacts_dir)
                    )
                except Exception:
                    docling_failed = True
                    rapid_indices.extend(chunk)

        page_readings = []
        warnings = []
        confs = []

        for idx in range(limit):
            if idx in digital_texts:
                page_readings.append(
                    {
                        "page": idx + 1,
                        "text": digital_texts[idx],
                        "method": "pdf_text",
                        "confidence": None,
                        "engine": "pymupdf_text",
                    }
                )
                continue

            if idx in docling_texts and not docling_failed:
                md_text = docling_texts[idx]
                if len(md_text.strip()) >= 40:
                    page_readings.append(
                        {
                            "page": idx + 1,
                            "text": md_text,
                            "method": "pdf_ocr",
                            "confidence": None,
                            "engine": "docling",
                        }
                    )
                    continue
                img = _render_pdf_page_image(doc[idx], dpi)
                r_text, r_conf = _ocr_image_rapid(img)
                if len(r_text.strip()) > len(md_text.strip()):
                    conf_pct = int(round(r_conf * 100)) if r_conf is not None else None
                    if conf_pct is not None:
                        confs.append(conf_pct)
                    page_readings.append(
                        {
                            "page": idx + 1,
                            "text": r_text,
                            "method": "pdf_ocr",
                            "confidence": conf_pct,
                            "engine": "rapidocr_fallback",
                        }
                    )
                else:
                    page_readings.append(
                        {
                            "page": idx + 1,
                            "text": md_text,
                            "method": "pdf_ocr",
                            "confidence": None,
                            "engine": "docling",
                        }
                    )
                continue

            img = _render_pdf_page_image(doc[idx], dpi)
            r_text, r_conf = _ocr_image_rapid(img)
            conf_pct = int(round(r_conf * 100)) if r_conf is not None else None
            if conf_pct is not None:
                confs.append(conf_pct)
                if conf_pct < 70:
                    warnings.append(
                        f"Page {idx + 1}. Parts of this scan were hard to read. Check each value against the picture."
                    )
            page_readings.append(
                {
                    "page": idx + 1,
                    "text": r_text,
                    "method": "pdf_ocr",
                    "confidence": conf_pct,
                    "engine": "rapidocr_rows",
                }
            )

    if max_pages and total_pages > max_pages:
        warnings.append(
            f"Read first {max_pages} of {total_pages} pages."
        )

    used_ocr = any(p["method"] == "pdf_ocr" for p in page_readings)
    overall_conf = round(sum(confs) / len(confs)) if confs else None
    return {
        "ok": True,
        "method": "pdf_ocr" if used_ocr else "pdf_text",
        "text": "\n\f\n".join(p["text"] for p in page_readings).strip(),
        "pages": len(page_readings),
        "ocrConfidence": overall_conf,
        "warnings": warnings,
        "pageReadings": page_readings,
    }


def _process_task(task: dict[str, Any]) -> list[dict[str, Any]]:
    """Process one PDF batch or image file in a worker process."""
    file_path = Path(task["abs_path"])
    rel_path = task["rel_path"]
    mode = task["mode"]
    total_pages = task["total_pages"]

    if task["kind"] == "image":
        t0 = time.perf_counter()
        try:
            with Image.open(file_path) as raw:
                img = _cap_image_dim(ImageOps.exif_transpose(raw).convert("RGB"))
                text, conf = _ocr_image_rapid(img)
            return [
                PageOCRRecord(
                    file=file_path.name,
                    rel_path=rel_path,
                    page_num=1,
                    total_pages=1,
                    width_pt=float(img.width),
                    height_pt=float(img.height),
                    engine="rapidocr_rows",
                    char_count=len(text),
                    confidence=conf,
                    elapsed_sec=round(time.perf_counter() - t0, 3),
                    text=text,
                ).to_dict()
            ]
        except Exception as exc:
            return [
                PageOCRRecord(
                    file=file_path.name,
                    rel_path=rel_path,
                    page_num=1,
                    total_pages=1,
                    width_pt=0.0,
                    height_pt=0.0,
                    engine="error",
                    char_count=0,
                    confidence=None,
                    elapsed_sec=round(time.perf_counter() - t0, 3),
                    text="",
                    error=str(exc),
                ).to_dict()
            ]

    page_indices: list[int] = task["page_indices"]
    page_sizes: dict[int, tuple[float, float]] = {}
    rapid_indices: list[int] = []
    docling_indices: list[int] = []

    with pymupdf.open(file_path) as doc:
        for idx in page_indices:
            rect = doc[idx].rect
            w, h = round(float(rect.width), 1), round(float(rect.height), 1)
            page_sizes[idx] = (w, h)
            if mode == "rapidocr":
                rapid_indices.append(idx)
            elif mode == "docling":
                docling_indices.append(idx)
            elif is_narrow_receipt_page(w, h):
                rapid_indices.append(idx)
            else:
                docling_indices.append(idx)

    docling_texts: dict[int, str] = {}
    docling_elapsed_per_page = 0.0
    docling_error: str | None = None
    if docling_indices:
        t_doc = time.perf_counter()
        try:
            docling_texts = _run_docling_subset(file_path, docling_indices)
            docling_elapsed_per_page = (time.perf_counter() - t_doc) / len(docling_indices)
        except Exception as exc:
            docling_error = str(exc)

    records: list[dict[str, Any]] = []
    with pymupdf.open(file_path) as doc:
        for idx in page_indices:
            w, h = page_sizes[idx]
            if idx in docling_indices and docling_error is None:
                text = docling_texts.get(idx, "")
                if len(text.strip()) < 40:
                    t0 = time.perf_counter()
                    img = _render_pdf_page_image(doc[idx], _WORKER_DPI)
                    r_text, r_conf = _ocr_image_rapid(img)
                    if len(r_text.strip()) > len(text.strip()):
                        records.append(
                            PageOCRRecord(
                                file=file_path.name,
                                rel_path=rel_path,
                                page_num=idx + 1,
                                total_pages=total_pages,
                                width_pt=w,
                                height_pt=h,
                                engine="rapidocr_fallback",
                                char_count=len(r_text),
                                confidence=r_conf,
                                elapsed_sec=round(
                                    docling_elapsed_per_page + (time.perf_counter() - t0), 3
                                ),
                                text=r_text,
                            ).to_dict()
                        )
                        continue
                records.append(
                    PageOCRRecord(
                        file=file_path.name,
                        rel_path=rel_path,
                        page_num=idx + 1,
                        total_pages=total_pages,
                        width_pt=w,
                        height_pt=h,
                        engine="docling",
                        char_count=len(text),
                        confidence=None,
                        elapsed_sec=round(docling_elapsed_per_page, 3),
                        text=text,
                    ).to_dict()
                )
            else:
                t0 = time.perf_counter()
                try:
                    img = _render_pdf_page_image(doc[idx], _WORKER_DPI)
                    text, conf = _ocr_image_rapid(img)
                    engine_label = (
                        "rapidocr_fallback" if docling_error else "rapidocr_rows"
                    )
                    records.append(
                        PageOCRRecord(
                            file=file_path.name,
                            rel_path=rel_path,
                            page_num=idx + 1,
                            total_pages=total_pages,
                            width_pt=w,
                            height_pt=h,
                            engine=engine_label,
                            char_count=len(text),
                            confidence=conf,
                            elapsed_sec=round(time.perf_counter() - t0, 3),
                            text=text,
                            error=docling_error,
                        ).to_dict()
                    )
                except Exception as exc:
                    records.append(
                        PageOCRRecord(
                            file=file_path.name,
                            rel_path=rel_path,
                            page_num=idx + 1,
                            total_pages=total_pages,
                            width_pt=w,
                            height_pt=h,
                            engine="error",
                            char_count=0,
                            confidence=None,
                            elapsed_sec=round(time.perf_counter() - t0, 3),
                            text="",
                            error=str(exc),
                        ).to_dict()
                    )
    return records


def load_existing_pages(pages_jsonl: Path) -> dict[tuple[str, int], dict[str, Any]]:
    """Load previously completed pages for resume support."""
    completed: dict[tuple[str, int], dict[str, Any]] = {}
    if not pages_jsonl.exists():
        return completed
    for line in pages_jsonl.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        rec = json.loads(line)
        if not rec.get("error"):
            completed[(rec["file"], int(rec["page_num"]))] = rec
    return completed


def build_tasks(
    input_dir: Path,
    mode: str,
    batch_size: int,
    completed: dict[tuple[str, int], dict[str, Any]],
) -> tuple[list[Path], list[dict[str, Any]]]:
    """Discover PDFs and images and split remaining pages into worker batches."""
    files = sorted(
        p
        for p in input_dir.iterdir()
        if p.is_file() and p.suffix.lower() in SUPPORTED_EXTENSIONS
    )
    tasks: list[dict[str, Any]] = []
    for path in files:
        rel_path = path.name
        if path.suffix.lower() == ".pdf":
            with pymupdf.open(path) as doc:
                n_pages = len(doc)
            pending = [
                i for i in range(n_pages) if (path.name, i + 1) not in completed
            ]
            for start in range(0, len(pending), batch_size):
                tasks.append(
                    {
                        "kind": "pdf",
                        "abs_path": str(path),
                        "rel_path": rel_path,
                        "total_pages": n_pages,
                        "page_indices": pending[start : start + batch_size],
                        "mode": mode,
                    }
                )
        elif (path.name, 1) not in completed:
            tasks.append(
                {
                    "kind": "image",
                    "abs_path": str(path),
                    "rel_path": rel_path,
                    "total_pages": 1,
                    "page_indices": [0],
                    "mode": mode,
                }
            )
    return files, tasks


def write_outputs(
    output_dir: Path,
    files: list[Path],
    all_records: list[dict[str, Any]],
    elapsed_total: float,
    mode: str,
) -> dict[str, Any]:
    """Write sorted pages.jsonl, per-document Markdown, documents.json, and run_summary.json."""
    md_dir = output_dir / "markdown"
    md_dir.mkdir(parents=True, exist_ok=True)

    deduped: dict[tuple[str, int], dict[str, Any]] = {}
    for rec in all_records:
        deduped[(rec["file"], int(rec["page_num"]))] = rec

    by_file: dict[str, list[dict[str, Any]]] = {}
    for rec in deduped.values():
        by_file.setdefault(rec["file"], []).append(rec)

    ordered_records: list[dict[str, Any]] = []
    documents: list[dict[str, Any]] = []

    for fpath in files:
        recs = sorted(by_file.get(fpath.name, []), key=lambda r: int(r["page_num"]))
        ordered_records.extend(recs)

        md_sections = [f"# {fpath.name}\n"]
        doc_pages_text: list[str] = []
        engines: dict[str, int] = {}
        for r in recs:
            engines[r["engine"]] = engines.get(r["engine"], 0) + 1
            header = (
                f"## Page {r['page_num']} / {r['total_pages']} "
                f"(`{r['engine']}`, `{r['width_pt']}x{r['height_pt']} pt`)"
            )
            body = r["text"].strip() or "_[No text extracted]_"
            md_sections.append(f"{header}\n\n{body}\n")
            doc_pages_text.append(
                f"--- PAGE {r['page_num']} ({r['engine']}) ---\n{r['text']}"
            )

        md_path = md_dir / f"{fpath.stem}.md"
        md_path.write_text("\n".join(md_sections), encoding="utf-8")

        documents.append(
            {
                "file": fpath.name,
                "pages": len(recs),
                "engines": engines,
                "total_chars": sum(int(r["char_count"]) for r in recs),
                "errors": [r["error"] for r in recs if r.get("error")],
                "markdown_file": str(md_path),
                "text": "\n\n".join(doc_pages_text),
            }
        )

    pages_jsonl = output_dir / "pages.jsonl"
    with pages_jsonl.open("w", encoding="utf-8") as fh:
        for r in ordered_records:
            fh.write(json.dumps(r, ensure_ascii=False) + "\n")

    (output_dir / "documents.json").write_text(
        json.dumps(documents, indent=2, ensure_ascii=False), encoding="utf-8"
    )

    engine_counts: dict[str, int] = {}
    for r in ordered_records:
        engine_counts[r["engine"]] = engine_counts.get(r["engine"], 0) + 1

    summary = {
        "mode": mode,
        "total_files": len(files),
        "total_pages": len(ordered_records),
        "engine_counts": engine_counts,
        "empty_pages": sum(1 for r in ordered_records if int(r["char_count"]) == 0),
        "error_pages": sum(1 for r in ordered_records if r.get("error")),
        "elapsed_sec": round(elapsed_total, 2),
        "output_dir": str(output_dir),
    }
    (output_dir / "run_summary.json").write_text(
        json.dumps(summary, indent=2), encoding="utf-8"
    )
    return summary


def serve_stdio(
    default_mode: str, default_dpi: int, default_artifacts_dir: str | None
) -> None:
    """Persistent NDJSON stdio worker loop; writes pure JSON lines to original stdout."""
    global _WORKER_DOCLING_ARTIFACTS, _WORKER_THREADS
    _WORKER_DOCLING_ARTIFACTS = default_artifacts_dir
    _WORKER_THREADS = max(1, min(8, os.cpu_count() or 4))

    real_stdout = sys.stdout
    with contextlib.redirect_stdout(sys.stderr):
        _ensure_rapid(_WORKER_THREADS)

    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        req_id = None
        try:
            req = json.loads(line)
            req_id = req.get("id")
            if req.get("action") == "ping":
                payload: dict[str, Any] = {"ok": True, "id": req_id, "ready": True}
            else:
                file_path = Path(req["file_path"])
                mode = str(req.get("mode") or default_mode)
                dpi = int(req.get("dpi") or default_dpi)
                max_pages = req.get("max_pages")
                art_dir = req.get("artifacts_dir") or default_artifacts_dir
                with contextlib.redirect_stdout(sys.stderr):
                    payload = read_single_document(
                        file_path=file_path,
                        mode=mode,
                        dpi=dpi,
                        max_pages=int(max_pages) if max_pages else None,
                        artifacts_dir=art_dir,
                    )
                payload["id"] = req_id
        except Exception as exc:
            payload = {"ok": False, "id": req_id, "error": str(exc)}

        real_stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
        real_stdout.flush()


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Hybrid Docling + RapidOCR extractor for scanned invoice PDFs and images."
    )
    parser.add_argument(
        "input_dir",
        type=Path,
        nargs="?",
        help="Folder containing PDFs/images (omit when using --single-file or --serve)",
    )
    parser.add_argument(
        "--single-file",
        type=Path,
        default=None,
        help="Read one PDF or image and print JSON to stdout",
    )
    parser.add_argument(
        "--serve",
        action="store_true",
        help="Run persistent NDJSON stdio OCR worker for BusinessOS",
    )
    parser.add_argument(
        "--check",
        action="store_true",
        help="Check Python OCR dependencies (PyMuPDF, RapidOCR, Docling) and exit",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=None,
        help="Output folder (default: <input_dir>/_ocr_output)",
    )
    parser.add_argument(
        "--mode",
        choices=("hybrid", "docling", "rapidocr", "force_ocr"),
        default="hybrid",
        help="hybrid routes narrow strips to RapidOCR and full pages to Docling",
    )
    parser.add_argument("--dpi", type=int, default=250, help="Rasterization DPI for RapidOCR")
    parser.add_argument("--workers", type=int, default=1, help="Parallel worker processes")
    parser.add_argument("--batch-size", type=int, default=6, help="Pages per worker batch")
    parser.add_argument(
        "--max-pages",
        type=int,
        default=None,
        help="Optional max pages for --single-file",
    )
    parser.add_argument(
        "--no-resume",
        action="store_true",
        help="Reprocess all pages instead of skipping completed pages in pages.jsonl",
    )
    parser.add_argument(
        "--artifacts-dir",
        type=Path,
        default=None,
        help="Optional local Docling model artifacts directory for offline runs",
    )
    args = parser.parse_args()

    art_str = str(args.artifacts_dir.resolve()) if args.artifacts_dir else None

    if args.check:
        status: dict[str, Any] = {"ok": True, "python": sys.version.split()[0], "engines": {}}
        for mod_name in ("pymupdf", "PIL", "rapidocr", "onnxruntime", "docling"):
            try:
                __import__(mod_name)
                status["engines"][mod_name] = True
            except Exception:
                status["engines"][mod_name] = False
        status["ok"] = bool(status["engines"].get("pymupdf") and status["engines"].get("rapidocr"))
        print(json.dumps(status, indent=2), flush=True)
        if not status["ok"]:
            sys.exit(1)
        return

    if args.serve:
        serve_stdio(args.mode, args.dpi, art_str)
        return

    if args.single_file is not None:
        real_stdout = sys.stdout
        with contextlib.redirect_stdout(sys.stderr):
            res = read_single_document(
                file_path=args.single_file.resolve(),
                mode=args.mode,
                dpi=args.dpi,
                max_pages=args.max_pages,
                artifacts_dir=art_str,
                batch_size=args.batch_size,
            )
        real_stdout.write(json.dumps(res, ensure_ascii=False) + "\n")
        real_stdout.flush()
        return

    if args.input_dir is None:
        parser.error("input_dir is required unless --single-file or --serve is specified")

    input_dir = args.input_dir.resolve()
    output_dir = (args.output or (input_dir / "_ocr_output")).resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    pages_jsonl = output_dir / "pages.jsonl"

    completed = {} if args.no_resume else load_existing_pages(pages_jsonl)
    files, tasks = build_tasks(
        input_dir, mode=args.mode, batch_size=args.batch_size, completed=completed
    )
    all_records = list(completed.values())

    if not files:
        print(f"No supported PDFs or images found in {input_dir}", flush=True)
        return

    t_start = time.perf_counter()
    if tasks:
        cpu_count = os.cpu_count() or 4
        workers = max(1, min(args.workers, len(tasks)))
        threads_per_worker = max(1, min(8, cpu_count // workers))

        pending_pages = sum(len(t["page_indices"]) for t in tasks)
        print(
            f"Starting OCR ({args.mode}) on {pending_pages} remaining pages "
            f"({len(completed)} cached) across {workers} worker(s)...",
            flush=True,
        )

        if workers == 1:
            _init_worker(args.mode, args.dpi, art_str, threads_per_worker)
            for idx, task in enumerate(tasks, start=1):
                recs = _process_task(task)
                all_records.extend(recs)
                with pages_jsonl.open("a", encoding="utf-8") as fh:
                    for r in recs:
                        fh.write(json.dumps(r, ensure_ascii=False) + "\n")
                print(
                    f"[{idx}/{len(tasks)}] {task['rel_path']} "
                    f"pages {task['page_indices'][0]+1}-{task['page_indices'][-1]+1} "
                    f"({sum(r['elapsed_sec'] for r in recs):.1f}s)",
                    flush=True,
                )
        else:
            with concurrent.futures.ProcessPoolExecutor(
                max_workers=workers,
                initializer=_init_worker,
                initargs=(args.mode, args.dpi, art_str, threads_per_worker),
            ) as pool:
                futures = {pool.submit(_process_task, t): t for t in tasks}
                done_count = 0
                for fut in concurrent.futures.as_completed(futures):
                    t = futures[fut]
                    done_count += 1
                    recs = fut.result()
                    all_records.extend(recs)
                    with pages_jsonl.open("a", encoding="utf-8") as fh:
                        for r in recs:
                            fh.write(json.dumps(r, ensure_ascii=False) + "\n")
                    print(
                        f"[{done_count}/{len(tasks)}] {t['rel_path']} "
                        f"pages {t['page_indices'][0]+1}-{t['page_indices'][-1]+1} done",
                        flush=True,
                    )

    summary = write_outputs(
        output_dir=output_dir,
        files=files,
        all_records=all_records,
        elapsed_total=time.perf_counter() - t_start,
        mode=args.mode,
    )
    print(json.dumps(summary, indent=2), flush=True)


if __name__ == "__main__":
    main()
