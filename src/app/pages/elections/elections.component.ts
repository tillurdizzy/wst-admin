import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { TableModule } from 'primeng/table';
import { InputTextModule } from 'primeng/inputtext';
import { SelectModule } from 'primeng/select';
import { ButtonModule } from 'primeng/button';
import { TextareaModule } from 'primeng/textarea';
import { ToastModule } from 'primeng/toast';
import { MessageService } from 'primeng/api';
import { SupabaseService } from '../../services/supabase.service';

export interface ElectionRow {
  ownerId: string;
  name: string;
  email: string | null;
  phone: string | null;
  unit: number | null;
  units: string;
  unitCount: number;
  electionId: number | null;
  electionIds: number[];
  created_at: string | null;
  notes: string | null;
  vote: string | null;
  proxy: string | null;
  group: string | null;
  booklet: boolean | null;
  message: string | null;
  gmail: string | null;
  usps: string | null;
  sign_now: string | null;
}

@Component({
  selector: 'app-elections',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    TableModule,
    InputTextModule,
    SelectModule,
    ButtonModule,
    TextareaModule,
    ToastModule,
  ],
  templateUrl: './elections.component.html',
  styleUrl: './elections.component.scss',
  providers: [MessageService],
})
export class ElectionsComponent implements OnInit {
  rows: ElectionRow[] = [];
  filtered: ElectionRow[] = [];
  selected: ElectionRow | null = null;
  loading = false;
  savingGroup = false;
  loadError = '';
  groupMessage = '';
  error = '';
  search = '';
  votingFor = '0.0';
  votingForUnits = 0;
  votingAgainst = '0.0';
  votingAgainstUnits = 0;

  canvasGroup = '';

  actionChoices = [
    { label: 'Sent SignNow', value: 'Sent SignNow' },
    { label: 'Proxy Collected', value: 'Proxy Collected' },
    { label: 'Proxy Promised', value: 'Proxy Promised' },
    { label: 'In Person', value: 'In Person' },
    { label: 'Voting FOR', value: 'Voting FOR' },
    { label: 'Voting AGAINST', value: 'Voting AGAINST' },
    { label: 'Sent text', value: 'Sent text' },
    { label: 'Sent email', value: 'Sent email' },
  ];

  presets = [
    { label: 'All owners', value: 'all' },
    { label: 'Proxy collected', value: 'proxycollected' },
    { label: 'SignNow', value: 'signnow' },
    { label: 'Sort by unit', value: 'sortunit' },
    { label: 'Sort by vote', value: 'sortvote' },
  ];
  preset = 'all';

  constructor(
    private supabase: SupabaseService,
    private messages: MessageService
  ) {}

  async ngOnInit() {
    await this.load();
  }

  onSearch() {
    this.applyFilters();
  }

  onPreset() {
    this.applyFilters();
  }

  onRowSelect(event: { data?: ElectionRow | ElectionRow[] }) {
    const row = event?.data;
    if (!row) return;
    this.selected = Array.isArray(row) ? row[0] ?? null : row;
    this.hydrate();
  }

  get totalUnitCount(): number {
    return this.rows.reduce((sum, r) => sum + r.unitCount, 0);
  }

  get filteredUnitCount(): number {
    return this.filtered.reduce((sum, r) => sum + r.unitCount, 0);
  }

  private hydrate() {
    this.canvasGroup = '';
    this.groupMessage = '';
    this.error = '';
  }

  async load() {
    this.loading = true;
    this.loadError = '';
    const [ownersRes, linksRes, ballotsRes, unitsRes] = await Promise.all([
      this.supabase.client.from('owners').select('owner_id, firstname, lastname, email, cell'),
      this.supabase.client.from('unit_owners').select('unit, owner_id'),
      this.supabase.client.from('election').select('id, created_at, name, unit, notes, vote, proxy, "group", booklet, message, gmail, usps, sign_now, owner_id'),
      this.supabase.client.from('units').select('unit, share'),
    ]);
    this.loading = false;
    if (ownersRes.error) {
      this.loadError = ownersRes.error.message;
      this.rows = [];
      this.filtered = [];
      return;
    }

    const unitsByOwner = new Map<string, number[]>();
    for (const link of linksRes.data ?? []) {
      const list = unitsByOwner.get(link.owner_id) ?? [];
      list.push(link.unit);
      unitsByOwner.set(link.owner_id, list);
    }

    const byOwner = new Map<string, any[]>();
    const byUnit = new Map<number, any>();
    for (const ballot of ballotsRes.data ?? []) {
      if (ballot.owner_id) {
        const list = byOwner.get(ballot.owner_id) ?? [];
        list.push(ballot);
        byOwner.set(ballot.owner_id, list);
      }
      const prevUnit = ballot.unit != null ? byUnit.get(ballot.unit) : undefined;
      if (ballot.unit != null && (!prevUnit || ballot.id > prevUnit.id)) byUnit.set(ballot.unit, ballot);
    }

    this.rows = (ownersRes.data ?? []).map((owner: any) => {
      const units = (unitsByOwner.get(owner.owner_id) ?? []).sort((a: number, b: number) => a - b);
      const ballotMap = new Map<number, any>();
      for (const u of units) {
        const b = byUnit.get(u);
        if (b) ballotMap.set(b.id, b);
      }
      for (const b of byOwner.get(owner.owner_id) ?? []) {
        ballotMap.set(b.id, b);
      }
      const ownerBallots = Array.from(ballotMap.values()).sort((a, b) => a.id - b.id);
      const electionIds = ownerBallots.map((b) => b.id);
      const primaryBallot =
        ownerBallots.find((b) => (b.proxy ?? '').trim().toLowerCase() === 'collected') ??
        (units.length ? byUnit.get(units[0]) : undefined) ??
        ownerBallots[ownerBallots.length - 1];
      return {
        ownerId: owner.owner_id,
        name: [owner.firstname, owner.lastname].filter(Boolean).join(' ').trim(),
        email: owner.email ?? null,
        phone: owner.cell ?? null,
        unit: units[0] ?? primaryBallot?.unit ?? null,
        units: units.join(', '),
        unitCount: units.length,
        electionId: primaryBallot?.id ?? null,
        electionIds,
        created_at: primaryBallot?.created_at ?? null,
        notes: primaryBallot?.notes ?? null,
        vote: primaryBallot?.vote ?? null,
        proxy: primaryBallot?.proxy ?? null,
        group: primaryBallot?.group ?? null,
        message: primaryBallot?.message ?? null,
        gmail: primaryBallot?.gmail ?? null,
        usps: primaryBallot?.usps ?? null,
        sign_now: primaryBallot?.sign_now ?? null,
      } as ElectionRow;
    });

    this.applyFilters();
    const shares = this.calcVoteShares(unitsRes.data ?? [], unitsByOwner);
    this.votingFor = shares.forPct;
    this.votingForUnits = shares.forUnits;
    this.votingAgainst = shares.againstPct;
    this.votingAgainstUnits = shares.againstUnits;
    if (this.selected) {
      this.selected = this.rows.find((r) => r.ownerId === this.selected!.ownerId) ?? null;
    }
  }

  private calcVoteShares(
    unitRows: { unit: number; share: number | string | null }[],
    unitsByOwner: Map<string, number[]>
  ): { forPct: string; forUnits: number; againstPct: string; againstUnits: number } {
    const shareByUnit = new Map<number, number>();
    let total = 0;
    for (const row of unitRows) {
      const share = Number(row.share);
      if (!Number.isFinite(share) || share <= 0) continue;
      shareByUnit.set(row.unit, share);
      total += share;
    }
    if (!total) return { forPct: '0.0', forUnits: 0, againstPct: '0.0', againstUnits: 0 };

    const forUnits = new Set<number>();
    const againstUnits = new Set<number>();
    for (const owner of this.rows) {
      const v = (owner.vote ?? '').toUpperCase();
      if (v.includes('FOR')) {
        for (const unit of unitsByOwner.get(owner.ownerId) ?? []) forUnits.add(unit);
      } else if (v.includes('AGAINST')) {
        for (const unit of unitsByOwner.get(owner.ownerId) ?? []) againstUnits.add(unit);
      }
    }
    let forShare = 0;
    for (const unit of forUnits) forShare += shareByUnit.get(unit) ?? 0;
    let againstShare = 0;
    for (const unit of againstUnits) againstShare += shareByUnit.get(unit) ?? 0;
    return {
      forPct: ((forShare / total) * 100).toFixed(1),
      forUnits: forUnits.size,
      againstPct: ((againstShare / total) * 100).toFixed(1),
      againstUnits: againstUnits.size,
    };
  }

  applyFilters() {
    const q = this.search.trim().toLowerCase();
    this.filtered = this.rows.filter((row) => {
      const proxyCollected = (row.proxy ?? '').trim().toLowerCase() === 'collected';
      if (this.preset === 'proxycollected' && !proxyCollected) return false;
      if (this.preset === 'signnow' && (!row.sign_now?.trim() || proxyCollected)) return false;
      if (!q) return true;
      return (
        row.units.includes(q) ||
        row.name.toLowerCase().includes(q) ||
        (row.phone ?? '').toLowerCase().includes(q) ||
        (row.email ?? '').toLowerCase().includes(q) ||
        (row.vote ?? '').toLowerCase().includes(q) ||
        (row.proxy ?? '').toLowerCase().includes(q) ||
        (row.group ?? '').toLowerCase().includes(q) ||
        (row.notes ?? '').toLowerCase().includes(q)
      );
    });
    if (this.preset === 'sortvote') {
      const rank = (value: string | null) => {
        const v = (value ?? '').toUpperCase();
        if (v.includes('FOR')) return 0;
        if (v.includes('AGAINST')) return 1;
        return 9;
      };
      this.filtered.sort((a, b) => rank(a.vote) - rank(b.vote) || (a.unit ?? 9999) - (b.unit ?? 9999));
    } else if (this.preset === 'sortunit' || this.preset === 'proxycollected') {
      this.filtered.sort((a, b) => (a.unit ?? 9999) - (b.unit ?? 9999));
    } else {
      this.filtered.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    }
  }

  formatMonthDay(value: string | null) {
    if (!value) return '';
    const raw = String(value);
    const date = new Date(raw.includes('T') ? raw : raw.slice(0, 10) + 'T00:00:00');
    if (Number.isNaN(date.getTime())) return raw.slice(0, 10);
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }

  async saveGroup() {
    if (!this.selected) return;
    if (!this.selected.electionIds.length) {
      this.error = 'No ballot row for this owner. Run the seed script.';
      return;
    }
    if (!this.canvasGroup) {
      this.error = 'Select an action.';
      return;
    }
    const patch = this.actionPatch(this.canvasGroup);
    if (!Object.keys(patch).length) {
      this.error = 'Select an action.';
      return;
    }
    this.savingGroup = true;
    this.error = '';
    this.groupMessage = '';
    const { error } = await this.supabase.client
      .from('election')
      .update(patch)
      .in('id', this.selected.electionIds);
    this.savingGroup = false;
    if (error) {
      this.error = error.message;
      return;
    }
    const count = this.selected.electionIds.length;
    this.canvasGroup = '';
    this.groupMessage = count > 1 ? `Saved across ${count} units.` : 'Saved.';
    await this.load();
  }

  private actionPatch(choice: string): Record<string, unknown> {
    const today = new Date().toISOString().slice(0, 10);
    switch (choice) {
      case 'Proxy Collected': {
        const entry = [
          `Date: ${this.formatDate(new Date())}`,
          `User: ${this.supabase.user()?.email || 'unknown'}`,
          'Status: Proxy Collected',
        ].join('\n');
        const existing = (this.selected?.notes ?? '').trim();
        const notes = existing ? `${existing}\n\n${entry}` : entry;
        return { vote: 'FOR', proxy: 'Collected', notes };
      }
      case 'Proxy Promised': {
        const entry = [
          `Date: ${this.formatDate(new Date())}`,
          `User: ${this.supabase.user()?.email || 'unknown'}`,
          'Status: Proxy Promised',
        ].join('\n');
        const existing = (this.selected?.notes ?? '').trim();
        const notes = existing ? `${existing}\n\n${entry}` : entry;
        return { vote: 'FOR', proxy: 'Promised', notes };
      }
      case 'In Person': {
        const entry = [
          `Date: ${this.formatDate(new Date())}`,
          `User: ${this.supabase.user()?.email || 'unknown'}`,
          'Status: In Person',
        ].join('\n');
        const existing = (this.selected?.notes ?? '').trim();
        const notes = existing ? `${existing}\n\n${entry}` : entry;
        return { proxy: 'In Person', notes };
      }
      case 'Voting FOR': {
        const entry = [
          `Date: ${this.formatDate(new Date())}`,
          `User: ${this.supabase.user()?.email || 'unknown'}`,
          'Status: Voting FOR',
        ].join('\n');
        const existing = (this.selected?.notes ?? '').trim();
        const notes = existing ? `${existing}\n\n${entry}` : entry;
        return { vote: 'FOR', notes };
      }
      case 'Voting AGAINST': {
        const entry = [
          `Date: ${this.formatDate(new Date())}`,
          `User: ${this.supabase.user()?.email || 'unknown'}`,
          'Status: Voting AGAINST',
        ].join('\n');
        const existing = (this.selected?.notes ?? '').trim();
        const notes = existing ? `${existing}\n\n${entry}` : entry;
        return { vote: 'AGAINST', proxy: null, notes };
      }
      case 'Sent text':
        return { message: today };
      case 'Sent email':
        return { gmail: today };
      case 'Sent SignNow':
        return { sign_now: today };
      default:
        return {};
    }
  }

  private formatDate(date: Date) {
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }
}