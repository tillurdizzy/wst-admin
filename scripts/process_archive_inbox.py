#!/usr/bin/env python3
"""Process files dropped into the WST Archive Desktop Inbox.

For each file in the inbox folder:
  1. Extracts page count & text (or renders pages 1-2 for image-only scans via PyMuPDF)
  2. Classifies with Gemini into one of the 13 WST Archive categories, extracting
     doc_date (YYYY-MM-DD), short_description (kebab-case), and a 400-char text_sample
  3. Uploads the file directly to Cloudflare R2 (wst-archive) using the archive naming scheme
  4. Upserts the searchable metadata row into Supabase public.archive_uploads so it is
     immediately searchable and viewable on https://wst-management.vercel.app/archive
  5. Moves the processed original into <INBOX_DIR>/Processed/<category>/ (or Failed/ on error)

Usage:
    python scripts/process_archive_inbox.py
    python scripts/process_archive_inbox.py --dry-run
    python scripts/process_archive_inbox.py --folder "C:\\Users\\tillu\\Desktop\\WST Archive Inbox"
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import mimetypes
import os
import re
import shutil
import sys
import traceback
from pathlib import Path
from typing import Any

import boto3
from botocore.config import Config
import pymupdf
from google import genai
from google.genai import types
import requests

CATEGORIES: list[tuple[str, str]] = [
    ("01_Governance_Legal", "Bylaws, declarations, amendments, HOA rules, policies, legal notices, attorney correspondence"),
    ("02_Board_Meetings", "Board meeting agendas, minutes, packets, committee notes, maintenance/manager reports"),
    ("03_Financials_Budgets", "Budgets, balance sheets, income statements, reserve studies, audits, assessments, tax returns"),
    ("04_Banking_Statements", "Bank statements, CDs, checks, deposit slips, wire transfers, account reconciliations"),
    ("05_Invoices_Vendors", "Vendor invoices, proposals, bids, estimates, contracts, plumbing/roofing/landscaping/repair bills"),
    ("06_Insurance", "Insurance policies, certificates of insurance (COI), claims, renewals, master policy documents"),
    ("07_Owners_Units", "Owner correspondence, unit ledgers, violations, leases, owner info sheets, unit-specific files"),
    ("08_Elections_Annual", "Annual meeting notices, ballots, proxies, election results, candidate bios, quorum counts"),
    ("09_Unsorted_Review", "Unclear or miscellaneous documents that do not clearly fit another category"),
    ("10_Photos_Media", "Photos, inspection pictures, property images, diagrams/media files"),
    ("11_Office_Docs", "Rosters, spreadsheets, Word templates, administrative lists and office documents"),
    ("12_Emails", "Saved email files (.msg/.eml) or printed email chains"),
    ("13_Archives_Zips", "Compressed zip archives or bundled document exports"),
]
CATEGORY_NAMES = {name for name, _ in CATEGORIES}

IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".gif"}
TEXT_EXTS = {".txt", ".csv", ".md", ".log", ".json"}
SKIP_FILES = {"desktop.ini", "thumbs.db", ".ds_store"}
SAMPLE_LIMIT = 400
DEFAULT_SUPABASE_URL = "https://scvnxvnrhsloieranhht.supabase.co"
DEFAULT_SUPABASE_KEY = "sb_publishable_iIvS5C3M6lpimht4HN9gBw_jsjrfYHl"


def load_env_file(path: Path) -> None:
    if not path.exists():
        return
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
            value = value[1:-1]
        if key and key not in os.environ:
            os.environ[key] = value


def clean_text(text: str, limit: int = SAMPLE_LIMIT) -> str:
    collapsed = re.sub(r"\s+", " ", (text or "")).strip()
    if len(collapsed) <= limit:
        return collapsed
    return collapsed[: limit - 1].rstrip() + "…"


def slugify(text: str, fallback: str = "document") -> str:
    slug = re.sub(r"[^a-zA-Z0-9]+", "-", (text or "").strip().lower()).strip("-")
    slug = re.sub(r"-{2,}", "-", slug)
    return (slug[:64].rstrip("-")) or fallback


def file_sha1_short(path: Path) -> str:
    h = hashlib.sha1()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()[:6]


def fallback_file_date(path: Path) -> str:
    # Try to pick up YYYY-MM-DD from filename first
    m = re.search(r"\b((?:19|20)\d{2})[-_.](\d{2})[-_.](\d{2})\b", path.name)
    if m:
        return f"{m.group(1)}-{m.group(2)}-{m.group(3)}"
    ts = dt.datetime.fromtimestamp(path.stat().st_mtime)
    return ts.strftime("%Y-%m-%d")


def extract_pdf_content(path: Path) -> tuple[int, str, list[bytes]]:
    """Returns (page_count, extracted_text, rendered_page_jpegs_if_scanned)."""
    doc = pymupdf.open(path)
    try:
        page_count = len(doc)
        text_chunks: list[str] = []
        total_chars = 0
        for idx in range(min(page_count, 6)):
            page_text = doc[idx].get_text("text") or ""
            if page_text.strip():
                text_chunks.append(page_text.strip())
                total_chars += len(page_text)
                if total_chars >= 6000:
                    break

        combined = "\n\n".join(text_chunks).strip()
        images: list[bytes] = []
        if len(combined) < 80 and page_count > 0:
            # Image-only scanned PDF: render first 2 pages for Gemini Vision
            for idx in range(min(page_count, 2)):
                pix = doc[idx].get_pixmap(matrix=pymupdf.Matrix(1.5, 1.5))
                images.append(pix.tobytes("jpeg"))

        return page_count, combined[:6000], images
    finally:
        doc.close()


def build_classification_prompt(filename: str, ext: str, extracted_text: str, default_date: str) -> str:
    cat_lines = "\n".join(f"- {name}: {desc}" for name, desc in CATEGORIES)
    return (
        "You are organizing documents for the Westbury Square Townhomes HOA archive.\n"
        "Analyze the document content (and/or attached page images) and return a JSON object with:\n"
        "  - category: MUST be one of the exact category names listed below\n"
        "  - doc_date: document date in YYYY-MM-DD format (if only month & year appear, use YYYY-MM-01; "
        f"if only a year appears, use YYYY-00-00; if no date is found, use {default_date})\n"
        "  - short_description: concise 2-6 word lowercase kebab-case slug describing the document "
        "(e.g. 'board-meeting-minutes-december', 'roof-repair-invoice-bldg-4', 'unit-215-lease-agreement')\n"
        "  - text_sample: a clean plain-text summary/excerpt of key searchable details (names, unit numbers, "
        "vendors, amounts, topics), max 380 characters\n\n"
        f"Allowed categories:\n{cat_lines}\n\n"
        f"Original filename: {filename}\n"
        f"File extension: {ext}\n"
        + (f"\nExtracted text excerpt:\n{extracted_text}\n" if extracted_text else "\n(No embedded text extracted; rely on attached image(s) and filename.)\n")
    )


def classify_with_gemini(
    client: genai.Client,
    model_name: str,
    path: Path,
    extracted_text: str,
    page_images: list[bytes],
    default_date: str,
) -> dict[str, str]:
    ext = path.suffix.lower()
    prompt = build_classification_prompt(path.name, ext.lstrip(".") or "file", extracted_text, default_date)

    contents: list[Any] = [prompt]
    if ext in IMAGE_EXTS:
        mime = mimetypes.guess_type(path.name)[0] or "image/jpeg"
        contents.append(types.Part.from_bytes(data=path.read_bytes(), mime_type=mime))
    elif page_images:
        for img_bytes in page_images:
            contents.append(types.Part.from_bytes(data=img_bytes, mime_type="image/jpeg"))

    response = client.models.generate_content(
        model=model_name,
        contents=contents,
        config=types.GenerateContentConfig(
            response_mime_type="application/json",
            temperature=0.1,
        ),
    )

    raw_text = (response.text or "").strip()
    data = json.loads(raw_text)

    category = str(data.get("category", "")).strip()
    if category not in CATEGORY_NAMES:
        if ext == ".zip":
            category = "13_Archives_Zips"
        elif ext in IMAGE_EXTS:
            category = "10_Photos_Media"
        elif ext in {".msg", ".eml"}:
            category = "12_Emails"
        elif ext in {".doc", ".docx", ".xls", ".xlsx", ".xlsb", ".csv"}:
            category = "11_Office_Docs"
        else:
            category = "09_Unsorted_Review"

    doc_date = str(data.get("doc_date", "")).strip()
    if not re.match(r"^(19|20)\d{2}-\d{2}-\d{2}$", doc_date):
        doc_date = default_date

    short_desc = slugify(str(data.get("short_description", "")), fallback=slugify(path.stem))
    sample_source = str(data.get("text_sample", "")).strip() or extracted_text or path.name
    text_sample = clean_text(sample_source, SAMPLE_LIMIT)

    return {
        "category": category,
        "doc_date": doc_date,
        "short_description": short_desc,
        "text_sample": text_sample,
    }


def make_r2_client() -> tuple[Any, str]:
    account_id = os.environ.get("R2_ACCOUNT_ID", "").strip()
    access_key = os.environ.get("R2_ACCESS_KEY_ID", "").strip()
    secret_key = os.environ.get("R2_SECRET_ACCESS_KEY", "").strip()
    bucket = os.environ.get("R2_BUCKET_NAME", "wst-archive").strip() or "wst-archive"

    missing = [
        name
        for name, val in [
            ("R2_ACCOUNT_ID", account_id),
            ("R2_ACCESS_KEY_ID", access_key),
            ("R2_SECRET_ACCESS_KEY", secret_key),
        ]
        if not val
    ]
    if missing:
        raise RuntimeError(f"Missing R2 environment variable(s): {', '.join(missing)}")
    if not re.match(r"^[a-f0-9]{32}$", account_id, re.IGNORECASE):
        raise RuntimeError("R2_ACCOUNT_ID must be your 32-character hex Cloudflare Account ID.")

    s3 = boto3.client(
        "s3",
        endpoint_url=f"https://{account_id}.r2.cloudflarestorage.com",
        aws_access_key_id=access_key,
        aws_secret_access_key=secret_key,
        region_name="auto",
        config=Config(s3={"addressing_style": "path"}),
    )
    return s3, bucket


def get_supabase_auth() -> tuple[str, dict[str, str], str]:
    supabase_url = (
        os.environ.get("SUPABASE_URL")
        or os.environ.get("supabaseUrl")
        or DEFAULT_SUPABASE_URL
    ).strip().rstrip("/")
    service_role = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "").strip()

    if service_role:
        headers = {
            "apikey": service_role,
            "Content-Type": "application/json",
            "Prefer": "resolution=merge-duplicates,return=minimal",
        }
        if service_role.startswith("eyJ"):
            headers["Authorization"] = f"Bearer {service_role}"
        return supabase_url, headers, os.environ.get("SUPABASE_EMAIL", "inbox-script").strip() or "inbox-script"

    anon_key = (
        os.environ.get("SUPABASE_KEY")
        or os.environ.get("SUPABASE_ANON_KEY")
        or os.environ.get("supabaseKey")
        or DEFAULT_SUPABASE_KEY
    ).strip()
    email = os.environ.get("SUPABASE_EMAIL", "").strip()
    password = os.environ.get("SUPABASE_PASSWORD", "").strip()

    if not email or not password:
        raise RuntimeError(
            "Provide either SUPABASE_SERVICE_ROLE_KEY or SUPABASE_EMAIL + SUPABASE_PASSWORD in scripts/archive-inbox.env"
        )

    auth_resp = requests.post(
        f"{supabase_url}/auth/v1/token?grant_type=password",
        headers={"apikey": anon_key, "Content-Type": "application/json"},
        json={"email": email, "password": password},
        timeout=30,
    )
    if not auth_resp.ok:
        raise RuntimeError(f"Supabase login failed ({auth_resp.status_code}): {auth_resp.text}")

    access_token = auth_resp.json().get("access_token")
    if not access_token:
        raise RuntimeError("Supabase login did not return an access_token.")

    headers = {
        "apikey": anon_key,
        "Authorization": f"Bearer {access_token}",
        "Content-Type": "application/json",
        "Prefer": "resolution=merge-duplicates,return=minimal",
    }
    return supabase_url, headers, email


def upsert_supabase_record(supabase_url: str, headers: dict[str, str], record: dict[str, Any]) -> None:
    resp = requests.post(
        f"{supabase_url}/rest/v1/archive_uploads?on_conflict=output",
        headers=headers,
        json=record,
        timeout=30,
    )
    if not resp.ok:
        raise RuntimeError(f"Supabase insert failed ({resp.status_code}): {resp.text}")


def move_file_safely(src: Path, dest_dir: Path) -> Path:
    dest_dir.mkdir(parents=True, exist_ok=True)
    target = dest_dir / src.name
    if target.exists():
        stamp = dt.datetime.now().strftime("%Y%m%d-%H%M%S")
        target = dest_dir / f"{src.stem}_{stamp}{src.suffix}"
    shutil.move(str(src), str(target))
    return target


def collect_inbox_files(inbox_dir: Path) -> list[Path]:
    files: list[Path] = []
    for entry in sorted(inbox_dir.iterdir(), key=lambda p: p.name.lower()):
        if entry.is_dir():
            if entry.name.lower() in {"processed", "failed"}:
                continue
            # Also pick up files inside dropped subfolders
            for sub in sorted(entry.rglob("*"), key=lambda p: str(p).lower()):
                if sub.is_file() and sub.name.lower() not in SKIP_FILES:
                    files.append(sub)
        elif entry.is_file() and entry.name.lower() not in SKIP_FILES:
            files.append(entry)
    return files


def get_default_desktop() -> Path:
    if sys.platform == "win32":
        try:
            import winreg

            with winreg.OpenKey(
                winreg.HKEY_CURRENT_USER,
                r"Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders",
            ) as key:
                raw, _ = winreg.QueryValueEx(key, "Desktop")
                expanded = os.path.expandvars(str(raw))
                if expanded:
                    return Path(expanded)
        except Exception:
            pass
    onedrive_desktop = Path.home() / "OneDrive" / "Desktop"
    return onedrive_desktop if onedrive_desktop.exists() else (Path.home() / "Desktop")


def main() -> int:
    script_dir = Path(__file__).resolve().parent
    repo_root = script_dir.parent
    load_env_file(script_dir / "archive-inbox.env")
    load_env_file(repo_root / "scripts" / "archive-inbox.env")
    load_env_file(repo_root / ".env.local")

    default_inbox = os.environ.get("INBOX_DIR", "").strip() or str(get_default_desktop() / "WST Archive Inbox")

    parser = argparse.ArgumentParser(description="Process files from Desktop WST Archive Inbox.")
    parser.add_argument("--folder", default=default_inbox, help="Path to inbox folder")
    parser.add_argument("--dry-run", action="store_true", help="Classify files without uploading or moving them")
    parser.add_argument(
        "--model",
        default=os.environ.get("GEMINI_MODEL", "gemini-3.5-flash-lite"),
        help="Gemini model to use (default: gemini-3.5-flash-lite)",
    )
    args = parser.parse_args()

    inbox_dir = Path(args.folder)
    inbox_dir.mkdir(parents=True, exist_ok=True)
    (inbox_dir / "Processed").mkdir(exist_ok=True)
    (inbox_dir / "Failed").mkdir(exist_ok=True)

    print(f"WST Archive Inbox: {inbox_dir}")
    if args.dry_run:
        print("MODE: DRY RUN (no R2 uploads, no Supabase writes, no files moved)\n")

    files = collect_inbox_files(inbox_dir)
    if not files:
        print("No new files found in the inbox folder. Drop PDFs or documents there and run again.")
        return 0

    gemini_key = (os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY") or "").strip()
    if not gemini_key:
        print("ERROR: Missing GEMINI_API_KEY in scripts/archive-inbox.env (or environment).")
        return 1

    ai_client = genai.Client(api_key=gemini_key)

    s3_client = None
    bucket = ""
    supabase_url = ""
    supabase_headers: dict[str, str] = {}
    uploaded_by = ""

    if not args.dry_run:
        try:
            s3_client, bucket = make_r2_client()
            supabase_url, supabase_headers, uploaded_by = get_supabase_auth()
        except Exception as exc:
            print(f"CONFIGURATION ERROR: {exc}")
            return 1

    print(f"Found {len(files)} file(s) to process.\n")
    succeeded = 0
    failed = 0

    for idx, file_path in enumerate(files, start=1):
        print(f"[{idx}/{len(files)}] {file_path.name}")
        try:
            ext = file_path.suffix.lower()
            ext_clean = ext.lstrip(".") or "file"
            default_date = fallback_file_date(file_path)

            page_count: int | None = None
            extracted_text = ""
            page_images: list[bytes] = []

            if ext == ".pdf":
                page_count, extracted_text, page_images = extract_pdf_content(file_path)
            elif ext in TEXT_EXTS:
                extracted_text = file_path.read_text(encoding="utf-8", errors="ignore")[:6000]

            meta = classify_with_gemini(
                ai_client,
                args.model,
                file_path,
                extracted_text,
                page_images,
                default_date,
            )

            short_hash = file_sha1_short(file_path)
            category = meta["category"]
            doc_date = meta["doc_date"]
            short_desc = meta["short_description"]
            output_key = f"{category}/{doc_date}_{category}_{short_desc}_{short_hash}.{ext_clean}"

            record = {
                "output": output_key,
                "category": category,
                "doc_date": doc_date,
                "short_description": short_desc,
                "page_count": page_count,
                "file_ext": ext_clean,
                "text_sample": meta["text_sample"],
                "source_filename": file_path.name,
                "uploaded_by": uploaded_by or "dry-run",
            }

            print(f"    Category : {category}")
            print(f"    Date     : {doc_date}")
            print(f"    Desc     : {short_desc}" + (f" ({page_count} pgs)" if page_count else ""))
            print(f"    R2 Key   : {output_key}")

            if not args.dry_run:
                content_type = mimetypes.guess_type(file_path.name)[0] or (
                    "application/pdf" if ext == ".pdf" else "application/octet-stream"
                )
                s3_client.upload_file(
                    str(file_path),
                    bucket,
                    output_key,
                    ExtraArgs={"ContentType": content_type},
                )
                upsert_supabase_record(supabase_url, supabase_headers, record)
                moved_to = move_file_safely(file_path, inbox_dir / "Processed" / category)
                print(f"    Status   : Uploaded & indexed! Moved to Processed\\{category}\\{moved_to.name}\n")
            else:
                print(f"    Sample   : {meta['text_sample'][:120]}...\n")

            succeeded += 1
        except Exception as exc:
            failed += 1
            print(f"    ERROR    : {exc}")
            traceback.print_exc()
            if not args.dry_run:
                try:
                    moved_to = move_file_safely(file_path, inbox_dir / "Failed")
                    print(f"    Moved failing file to Failed\\{moved_to.name}\n")
                except Exception:
                    pass

    print(f"Done! Succeeded: {succeeded}, Failed: {failed}")
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
