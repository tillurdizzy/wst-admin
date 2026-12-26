import fs from 'node:fs';
import path from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import { jsonResponse, requireAdmin } from './_auth.js';

export interface ArchiveRecord {
  output: string;
  category: string;
  doc_date: string;
  short_description: string;
  page_count: number | null;
  file_ext: string;
  text_sample: string;
}

const KNOWN_CATEGORIES = [
  '01_Governance_Legal',
  '02_Board_Meetings',
  '03_Financials_Budgets',
  '04_Banking_Statements',
  '05_Invoices_Vendors',
  '06_Insurance',
  '07_Owners_Units',
  '08_Elections_Annual',
  '09_Unsorted_Review',
  '10_Photos_Media',
  '11_Office_Docs',
  '12_Emails',
  '13_Archives_Zips',
];

let cachedRecords: ArchiveRecord[] | null = null;
let cachedMtimeMs = 0;

function extractYear(dateStr: string): string | null {
  const m = (dateStr || '').match(/\b(19\d{2}|20\d{2})\b/);
  return m ? m[1] : null;
}

function normalizeRecord(raw: Record<string, unknown>): ArchiveRecord | null {
  const output = String(raw['output'] ?? raw['key'] ?? raw['r2_key'] ?? '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+/, '');
  if (!output) return null;

  const rawExt = String(raw['file_ext'] ?? '').trim().replace(/^\./, '').toLowerCase();
  const inferredExt = path.extname(output).replace(/^\./, '').toLowerCase();
  const file_ext = rawExt || inferredExt || 'file';

  const rawPages = raw['page_count'];
  const parsedPages = typeof rawPages === 'number' ? rawPages : Number(rawPages);
  const page_count =
    rawPages !== null && rawPages !== undefined && rawPages !== '' && Number.isFinite(parsedPages)
      ? parsedPages
      : null;

  const fileName = output.split('/').pop() || output;
  const short_description = String(
    raw['short_description'] ?? raw['description'] ?? raw['title'] ?? fileName
  ).trim();

  return {
    output,
    category: String(raw['category'] ?? 'Uncategorized').trim() || 'Uncategorized',
    doc_date: String(raw['doc_date'] ?? raw['date'] ?? '').trim(),
    short_description: short_description || fileName,
    page_count,
    file_ext,
    text_sample: String(raw['text_sample'] ?? '').trim(),
  };
}

function loadArchiveIndex(): { records: ArchiveRecord[]; found: boolean } {
  const candidates = [
    path.join(process.cwd(), 'data', 'archive_search_index.json'),
    path.join(process.cwd(), 'archive_search_index.json'),
  ];

  const filePath = candidates.find((p) => fs.existsSync(p));
  if (!filePath) {
    return { records: [], found: false };
  }

  const stat = fs.statSync(filePath);
  if (cachedRecords && stat.mtimeMs === cachedMtimeMs) {
    return { records: cachedRecords, found: true };
  }

  const rawText = fs.readFileSync(filePath, 'utf-8').trim();
  if (!rawText) {
    cachedRecords = [];
    cachedMtimeMs = stat.mtimeMs;
    return { records: [], found: true };
  }

  let parsed: unknown[];
  if (rawText.startsWith('[')) {
    parsed = JSON.parse(rawText);
  } else {
    // Also gracefully support JSONL if someone drops archive_index.jsonl content directly
    parsed = rawText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  }

  const records: ArchiveRecord[] = [];
  for (const item of parsed) {
    if (item && typeof item === 'object') {
      const normalized = normalizeRecord(item as Record<string, unknown>);
      if (normalized) records.push(normalized);
    }
  }

  records.sort((a, b) => {
    const dateA = a.doc_date || '';
    const dateB = b.doc_date || '';
    if (dateA !== dateB) {
      if (!dateA) return 1;
      if (!dateB) return -1;
      return dateB.localeCompare(dateA);
    }
    return a.output.localeCompare(b.output);
  });

  cachedRecords = records;
  cachedMtimeMs = stat.mtimeMs;
  return { records, found: true };
}

function sortRecords(records: ArchiveRecord[]): ArchiveRecord[] {
  return records.sort((a, b) => {
    const dateA = a.doc_date || '';
    const dateB = b.doc_date || '';
    if (dateA !== dateB) {
      if (!dateA) return 1;
      if (!dateB) return -1;
      return dateB.localeCompare(dateA);
    }
    return a.output.localeCompare(b.output);
  });
}

async function loadUploadedRecords(client: SupabaseClient): Promise<ArchiveRecord[]> {
  try {
    const { data, error } = await client
      .from('archive_uploads')
      .select('output, category, doc_date, short_description, page_count, file_ext, text_sample');

    if (error) {
      console.error('Failed to query archive_uploads:', error.message);
      return [];
    }

    const uploaded: ArchiveRecord[] = [];
    for (const row of data ?? []) {
      const normalized = normalizeRecord(row as Record<string, unknown>);
      if (normalized) uploaded.push(normalized);
    }
    return uploaded;
  } catch (err) {
    console.error('Unexpected error reading archive_uploads:', err);
    return [];
  }
}

function mergeRecords(base: ArchiveRecord[], uploaded: ArchiveRecord[]): ArchiveRecord[] {
  if (!uploaded.length) return base;
  const byKey = new Map<string, ArchiveRecord>();
  for (const r of base) {
    byKey.set(r.output, r);
  }
  for (const r of uploaded) {
    byKey.set(r.output, r);
  }
  return sortRecords(Array.from(byKey.values()));
}

export async function GET(request: Request): Promise<Response> {
  const auth = await requireAdmin(request);
  if (!auth.ok) return auth.response;

  try {
    const url = new URL(request.url);
    const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
    const category = (url.searchParams.get('category') ?? '').trim();
    const year = (url.searchParams.get('year') ?? '').trim();
    const metaOnly = url.searchParams.get('metaOnly') === '1';
    const page = Math.max(1, Number.parseInt(url.searchParams.get('page') ?? '1', 10) || 1);
    const pageSize = Math.min(
      200,
      Math.max(1, Number.parseInt(url.searchParams.get('pageSize') ?? '50', 10) || 50)
    );

    const { records: baseRecords, found } = loadArchiveIndex();
    const uploadedRecords = await loadUploadedRecords(auth.client);
    const records = mergeRecords(baseRecords, uploadedRecords);
    const terms = q ? q.split(/\s+/).filter(Boolean) : [];

    const yearSet = new Set<string>();
    const categorySet = new Set<string>();
    for (const r of records) {
      const y = extractYear(r.doc_date);
      if (y) yearSet.add(y);
      if (r.category) categorySet.add(r.category);
    }

    // Matches query + year (used to compute live category counts)
    const queryAndYearMatches = records.filter((record) => {
      if (year) {
        const docYear = extractYear(record.doc_date);
        if (year === 'pre-2015') {
          if (!docYear || Number.parseInt(docYear, 10) >= 2015) return false;
        } else if (docYear !== year) {
          return false;
        }
      }
      if (!terms.length) return true;
      const haystack = `${record.output} ${record.short_description} ${record.category} ${record.doc_date} ${record.text_sample}`.toLowerCase();
      return terms.every((term) => haystack.includes(term));
    });

    const categoryCounts: Record<string, number> = {};
    for (const r of queryAndYearMatches) {
      categoryCounts[r.category] = (categoryCounts[r.category] ?? 0) + 1;
    }

    const filtered = category
      ? queryAndYearMatches.filter((r) => r.category === category)
      : queryAndYearMatches;

    const total = metaOnly ? 0 : filtered.length;
    const totalPages = metaOnly ? 1 : Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(page, totalPages);
    const start = (safePage - 1) * pageSize;
    const items = metaOnly ? [] : filtered.slice(start, start + pageSize);

    const allCategories = categorySet.size
      ? Array.from(categorySet).sort((a, b) => a.localeCompare(b))
      : KNOWN_CATEGORIES;

    const years = Array.from(yearSet).sort((a, b) => b.localeCompare(a));

    return jsonResponse({
      items,
      total,
      totalIndexed: records.length,
      indexFound: found,
      page: safePage,
      pageSize,
      totalPages,
      categoryCounts,
      categories: allCategories,
      years,
    });
  } catch (err) {
    console.error('Archive search error:', err);
    return jsonResponse({ error: 'Failed to search archive index.' }, 500);
  }
}
