#!/usr/bin/env python3
"""Trim a heavy archive_index.jsonl file into a lightweight data/archive_search_index.json.

Usage:
    python scripts/build_archive_index.py path/to/archive_index.jsonl [output_path]

Default output path: data/archive_search_index.json
"""

from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path

SAMPLE_LEN = 400


def clean_sample(text: str, limit: int = SAMPLE_LEN) -> str:
    collapsed = re.sub(r"\s+", " ", (text or "")).strip()
    if len(collapsed) <= limit:
        return collapsed
    return collapsed[: limit - 1].rstrip() + "…"


def main() -> int:
    if len(sys.argv) < 2:
        print("Usage: python scripts/build_archive_index.py <archive_index.jsonl> [output.json]")
        return 1

    input_path = Path(sys.argv[1])
    if not input_path.exists():
        print(f"Error: Input file not found: {input_path}")
        return 1

    repo_root = Path(__file__).resolve().parent.parent
    output_path = Path(sys.argv[2]) if len(sys.argv) >= 3 else repo_root / "data" / "archive_search_index.json"
    output_path.parent.mkdir(parents=True, exist_ok=True)

    slim_records = []
    skipped = 0

    with input_path.open("r", encoding="utf-8") as f:
        for line_no, line in enumerate(f, start=1):
            line = line.strip()
            if not line:
                continue
            try:
                raw = json.loads(line)
            except json.JSONDecodeError as exc:
                print(f"Warning: skipping malformed JSON on line {line_no}: {exc}")
                skipped += 1
                continue

            output_key = (raw.get("output") or raw.get("key") or raw.get("r2_key") or "").strip()
            output_key = output_key.replace("\\", "/").lstrip("/")
            if not output_key:
                skipped += 1
                continue

            ext = (raw.get("file_ext") or os.path.splitext(output_key)[1]).lstrip(".").lower()
            full_text = raw.get("text_sample") or raw.get("full_text") or ""

            slim_records.append(
                {
                    "output": output_key,
                    "category": (raw.get("category") or "Uncategorized").strip(),
                    "doc_date": (raw.get("doc_date") or raw.get("date") or "").strip(),
                    "short_description": (
                        raw.get("short_description")
                        or raw.get("description")
                        or os.path.basename(output_key)
                    ).strip(),
                    "page_count": raw.get("page_count"),
                    "file_ext": ext or "file",
                    "text_sample": clean_sample(str(full_text), SAMPLE_LEN),
                }
            )

    with output_path.open("w", encoding="utf-8") as out:
        json.dump(slim_records, out, ensure_ascii=False, separators=(",", ":"))

    size_kb = output_path.stat().st_size / 1024
    print(f"Wrote {len(slim_records)} records to {output_path} ({size_kb:.1f} KB). Skipped: {skipped}.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
