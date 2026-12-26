import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { TableModule } from 'primeng/table';
import { InputTextModule } from 'primeng/inputtext';
import { SelectModule } from 'primeng/select';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { ToastModule } from 'primeng/toast';
import { MessageService } from 'primeng/api';
import { SupabaseService } from '../../services/supabase.service';

export interface ArchiveItem {
  output: string;
  category: string;
  doc_date: string;
  short_description: string;
  page_count: number | null;
  file_ext: string;
  text_sample: string;
}

interface ArchiveSearchResponse {
  items: ArchiveItem[];
  total: number;
  totalIndexed: number;
  indexFound: boolean;
  page: number;
  pageSize: number;
  totalPages: number;
  categoryCounts: Record<string, number>;
  categories: string[];
  years: string[];
  error?: string;
}

interface SelectOption {
  label: string;
  value: string;
}

const DEFAULT_CATEGORIES = [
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

@Component({
  selector: 'app-archive',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    TableModule,
    InputTextModule,
    SelectModule,
    ButtonModule,
    DialogModule,
    ToastModule,
  ],
  templateUrl: './archive.component.html',
  styleUrl: './archive.component.scss',
  providers: [MessageService],
})
export class ArchiveComponent implements OnInit {
  items: ArchiveItem[] = [];
  loading = false;
  loadError = '';
  apiUnavailable = false;
  hasSearched = false;

  search = '';
  selectedCategory = '';
  selectedYear = '';

  page = 1;
  pageSize = 50;
  total = 0;
  totalIndexed = 0;
  totalPages = 1;

  categoryOptions: SelectOption[] = [];
  yearOptions: SelectOption[] = [
    { label: 'All Years', value: '' },
    { label: 'Pre-2015', value: 'pre-2015' },
    ...Array.from({ length: 16 }, (_, i) => {
      const y = String(2015 + i);
      return { label: y, value: y };
    }),
  ];

  previewVisible = false;
  previewLoading = false;
  previewError = '';
  previewItem: ArchiveItem | null = null;
  previewRawUrl = '';
  previewSafeUrl: SafeResourceUrl | null = null;
  openingKey: string | null = null;

  constructor(
    private supabase: SupabaseService,
    private sanitizer: DomSanitizer,
    private messages: MessageService
  ) {
    this.buildCategoryOptions(DEFAULT_CATEGORIES, {});
  }

  async ngOnInit() {
    await this.fetchSearch(true);
  }

  get hasActiveFilters(): boolean {
    return !!(this.search.trim() || this.selectedCategory || this.selectedYear);
  }

  runSearch() {
    if (!this.hasActiveFilters) {
      this.hasSearched = false;
      this.items = [];
      this.total = 0;
      this.page = 1;
      this.totalPages = 1;
      void this.fetchSearch(true);
      return;
    }
    this.hasSearched = true;
    this.page = 1;
    void this.fetchSearch(false);
  }

  clearFilters() {
    this.search = '';
    this.selectedCategory = '';
    this.selectedYear = '';
    this.hasSearched = false;
    this.items = [];
    this.total = 0;
    this.page = 1;
    this.totalPages = 1;
    void this.fetchSearch(true);
  }

  prevPage() {
    if (this.page <= 1 || !this.hasSearched) return;
    this.page -= 1;
    void this.fetchSearch(false);
  }

  nextPage() {
    if (this.page >= this.totalPages || !this.hasSearched) return;
    this.page += 1;
    void this.fetchSearch(false);
  }

  formatCategory(cat: string): string {
    if (!cat) return 'Uncategorized';
    const match = cat.match(/^(\d{2})_(.+)$/);
    if (match) {
      return `${match[1]} · ${match[2].replace(/_/g, ' ')}`;
    }
    return cat.replace(/_/g, ' ');
  }

  categoryBadgeClass(cat: string): string {
    const num = Number.parseInt((cat || '').slice(0, 2), 10);
    if (!Number.isFinite(num)) return 'slate';
    if (num <= 2) return 'teal';
    if (num <= 4) return 'blue';
    if (num <= 7) return 'green';
    if (num <= 10) return 'amber';
    return 'slate';
  }

  fileName(key: string): string {
    const parts = (key || '').split('/');
    return parts[parts.length - 1] || key;
  }

  isPdf(ext: string): boolean {
    return (ext || '').toLowerCase() === 'pdf';
  }

  isImage(ext: string): boolean {
    return ['png', 'jpg', 'jpeg', 'gif', 'webp'].includes((ext || '').toLowerCase());
  }

  isInlinePreviewable(ext: string): boolean {
    const e = (ext || '').toLowerCase();
    return this.isPdf(e) || this.isImage(e) || e === 'txt' || e === 'csv';
  }

  private buildCategoryOptions(categories: string[], counts: Record<string, number>) {
    const totalCount = Object.values(counts).reduce((sum, n) => sum + n, 0);
    const list = categories.length ? categories : DEFAULT_CATEGORIES;
    this.categoryOptions = [
      {
        label: totalCount > 0 ? `All Categories (${totalCount})` : 'All Categories',
        value: '',
      },
      ...list.map((cat) => {
        const count = counts[cat];
        const clean = this.formatCategory(cat);
        return {
          label: count !== undefined ? `${clean} (${count})` : clean,
          value: cat,
        };
      }),
    ];
  }

  private async getAuthHeaders(): Promise<Record<string, string>> {
    const { data } = await this.supabase.client.auth.getSession();
    const token = data.session?.access_token;
    return token ? { Authorization: `Bearer ${token}` } : {};
  }

  async fetchSearch(metaOnly = false) {
    this.loading = true;
    this.loadError = '';
    this.apiUnavailable = false;

    try {
      const params = new URLSearchParams();
      if (metaOnly) {
        params.set('metaOnly', '1');
      } else {
        if (this.search.trim()) params.set('q', this.search.trim());
        if (this.selectedCategory) params.set('category', this.selectedCategory);
        if (this.selectedYear) params.set('year', this.selectedYear);
        params.set('page', String(this.page));
        params.set('pageSize', String(this.pageSize));
      }

      const headers = await this.getAuthHeaders();
      const res = await fetch(`/api/archive/search?${params.toString()}`, { headers });
      const contentType = res.headers.get('content-type') || '';

      if (!contentType.includes('application/json')) {
        const isLocal =
          window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
        if (isLocal && res.status === 404) {
          this.apiUnavailable = true;
        } else {
          this.loadError = `Archive API returned an unexpected response (HTTP ${res.status}).`;
        }
        this.items = [];
        this.total = 0;
        this.totalIndexed = 0;
        this.totalPages = 1;
        this.loading = false;
        return;
      }

      const data = (await res.json()) as ArchiveSearchResponse;
      if (!res.ok) {
        this.loadError = data.error || `Archive search failed (${res.status}).`;
        this.items = [];
        this.total = 0;
        this.loading = false;
        return;
      }

      this.items = metaOnly ? [] : (data.items ?? []);
      this.total = metaOnly ? 0 : (data.total ?? 0);
      this.totalIndexed = data.totalIndexed ?? 0;
      this.page = data.page ?? 1;
      this.totalPages = metaOnly ? 1 : (data.totalPages ?? 1);

      this.buildCategoryOptions(data.categories ?? DEFAULT_CATEGORIES, data.categoryCounts ?? {});
    } catch (err) {
      this.loadError = (err as Error).message || 'Unable to reach archive search API.';
      this.items = [];
      this.total = 0;
    } finally {
      this.loading = false;
    }
  }

  private async requestPresignedUrl(key: string, download = false): Promise<string> {
    const params = new URLSearchParams({ key });
    if (download) params.set('download', '1');
    const headers = await this.getAuthHeaders();
    const res = await fetch(`/api/archive/file?${params.toString()}`, { headers });
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      throw new Error('Archive API is not running locally. Use "vercel dev" or test on Vercel.');
    }
    const data = (await res.json()) as { url?: string; error?: string };
    if (!res.ok || !data.url) {
      throw new Error(data.error || `Could not open file (${res.status}).`);
    }
    return data.url;
  }

  async openPreview(item: ArchiveItem) {
    this.previewItem = item;
    this.previewVisible = true;
    this.previewLoading = true;
    this.previewError = '';
    this.previewRawUrl = '';
    this.previewSafeUrl = null;

    try {
      const url = await this.requestPresignedUrl(item.output, false);
      this.previewRawUrl = url;
      this.previewSafeUrl = this.sanitizer.bypassSecurityTrustResourceUrl(url);
    } catch (err) {
      this.previewError = (err as Error).message;
    } finally {
      this.previewLoading = false;
    }
  }

  async openInNewTab(item: ArchiveItem, download = false) {
    const popup = window.open('about:blank', '_blank');
    this.openingKey = item.output;
    try {
      const url = await this.requestPresignedUrl(item.output, download);
      if (popup) {
        popup.location.href = url;
      } else {
        window.open(url, '_blank', 'noopener');
      }
    } catch (err) {
      if (popup) popup.close();
      this.messages.add({
        severity: 'error',
        summary: 'Unable to open document',
        detail: (err as Error).message,
      });
    } finally {
      this.openingKey = null;
    }
  }

  openCurrentPreviewInTab() {
    if (this.previewRawUrl) {
      window.open(this.previewRawUrl, '_blank', 'noopener');
    } else if (this.previewItem) {
      void this.openInNewTab(this.previewItem, false);
    }
  }

  downloadCurrentPreview() {
    if (this.previewItem) {
      void this.openInNewTab(this.previewItem, true);
    }
  }

  closePreview() {
    this.previewVisible = false;
    this.previewSafeUrl = null;
    this.previewRawUrl = '';
    this.previewError = '';
  }
}
