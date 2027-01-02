import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { TableModule } from 'primeng/table';
import { InputTextModule } from 'primeng/inputtext';
import { SelectModule } from 'primeng/select';
import { ButtonModule } from 'primeng/button';
import { CheckboxModule } from 'primeng/checkbox';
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
  todo: string | null;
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
    CheckboxModule,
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
  savingAction = false;
  savingVote = false;
  savingProxy = false;
  savingTodo = false;
  loadError = '';
  actionMessage = '';
  voteMessage = '';
  proxyMessage = '';
  todoMessage = '';
  error = '';
  search = '';
  votingFor = '0.0';
  votingForUnits = 0;
  votingAgainst = '0.0';
  votingAgainstUnits = 0;

  selectedAction = '';
  selectedTodo = '';
  todoCustom = '';
  voteFor = false;
  voteAgainst = false;
  proxyCollected = false;
  proxyPromised = false;
  proxyInPerson = false;

  actionChoices = [
    { label: 'Sent SignNow', value: 'Sent SignNow' },
    { label: 'Sent Text', value: 'Sent Text' },
    { label: 'Sent Email', value: 'Sent Email' },
  ];

  todoChoices = [
    { label: 'Send SignNow', value: 'Send SignNow' },
    { label: 'Visit', value: 'Visit' },
    { label: 'Send Text Message', value: 'Send Text Message' },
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
    this.hydrate(true);
  }

  get totalUnitCount(): number {
    return this.rows.reduce((sum, r) => sum + r.unitCount, 0);
  }

  get filteredUnitCount(): number {
    return this.filtered.reduce((sum, r) => sum + r.unitCount, 0);
  }

  private hydrate(clearMessages = false) {
    const vote = (this.selected?.vote ?? '').trim().toUpperCase();
    const proxy = (this.selected?.proxy ?? '').trim().toLowerCase();
    this.voteFor = vote.includes('FOR');
    this.voteAgainst = vote.includes('AGAINST');
    this.proxyCollected = proxy === 'collected';
    this.proxyPromised = proxy === 'promised';
    this.proxyInPerson = proxy === 'in person';
    if (clearMessages) {
      this.selectedAction = '';
      this.selectedTodo = '';
      this.todoCustom = '';
      this.actionMessage = '';
      this.voteMessage = '';
      this.proxyMessage = '';
      this.todoMessage = '';
      this.error = '';
    }
  }

  async load() {
    this.loading = true;
    this.loadError = '';
    const [ownersRes, linksRes, ballotsRes, unitsRes] = await Promise.all([
      this.supabase.client.from('owners').select('owner_id, firstname, lastname, email, cell'),
      this.supabase.client.from('unit_owners').select('unit, owner_id'),
      this.supabase.client.from('election').select('id, created_at, name, unit, notes, vote, proxy, "group", booklet, message, gmail, usps, sign_now, todo, owner_id'),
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
        todo: primaryBallot?.todo ?? null,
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
      this.hydrate(false);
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
        (row.todo ?? '').toLowerCase().includes(q) ||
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

  async saveAction() {
    if (!this.selected) return;
    if (!this.selected.electionIds.length) {
      this.error = 'No ballot row for this owner. Run the seed script.';
      return;
    }
    const today = new Date().toISOString().slice(0, 10);
    let patch: Record<string, string> | null = null;
    if (this.selectedAction === 'Sent SignNow') patch = { sign_now: today };
    else if (this.selectedAction === 'Sent Text') patch = { message: today };
    else if (this.selectedAction === 'Sent Email') patch = { gmail: today };

    if (!patch) {
      this.error = 'Select an action.';
      return;
    }

    this.savingAction = true;
    this.error = '';
    this.actionMessage = '';
    const { error } = await this.supabase.client
      .from('election')
      .update(patch)
      .in('id', this.selected.electionIds);
    this.savingAction = false;
    if (error) {
      this.error = error.message;
      return;
    }
    const count = this.selected.electionIds.length;
    this.selectedAction = '';
    this.actionMessage = count > 1 ? `Saved across ${count} units.` : 'Saved.';
    await this.load();
  }

  async toggleVote(choice: 'FOR' | 'AGAINST', checked: boolean) {
    if (!this.selected) return;
    if (!this.selected.electionIds.length) {
      this.error = 'No ballot row for this owner. Run the seed script.';
      this.hydrate(false);
      return;
    }
    const nextVote = checked ? choice : null;
    this.voteFor = nextVote === 'FOR';
    this.voteAgainst = nextVote === 'AGAINST';

    this.savingVote = true;
    this.error = '';
    this.voteMessage = '';
    const { error } = await this.supabase.client
      .from('election')
      .update({ vote: nextVote })
      .in('id', this.selected.electionIds);
    this.savingVote = false;
    if (error) {
      this.error = error.message;
      this.hydrate(false);
      return;
    }
    const count = this.selected.electionIds.length;
    this.voteMessage = nextVote
      ? count > 1
        ? `Saved ${nextVote} across ${count} units.`
        : `Saved ${nextVote}.`
      : 'Vote cleared.';
    await this.load();
  }

  async toggleProxy(choice: 'Collected' | 'Promised' | 'In Person', checked: boolean) {
    if (!this.selected) return;
    if (!this.selected.electionIds.length) {
      this.error = 'No ballot row for this owner. Run the seed script.';
      this.hydrate(false);
      return;
    }
    const nextProxy = checked ? choice : null;
    this.proxyCollected = nextProxy === 'Collected';
    this.proxyPromised = nextProxy === 'Promised';
    this.proxyInPerson = nextProxy === 'In Person';

    this.savingProxy = true;
    this.error = '';
    this.proxyMessage = '';
    const { error } = await this.supabase.client
      .from('election')
      .update({ proxy: nextProxy })
      .in('id', this.selected.electionIds);
    this.savingProxy = false;
    if (error) {
      this.error = error.message;
      this.hydrate(false);
      return;
    }
    const count = this.selected.electionIds.length;
    this.proxyMessage = nextProxy
      ? count > 1
        ? `Saved ${nextProxy} across ${count} units.`
        : `Saved ${nextProxy}.`
      : 'Proxy cleared.';
    await this.load();
  }

  async saveTodo() {
    if (!this.selected) return;
    if (!this.selected.electionIds.length) {
      this.error = 'No ballot row for this owner. Run the seed script.';
      return;
    }
    const custom = this.todoCustom.trim();
    const value =
      this.selectedTodo && custom
        ? `${this.selectedTodo}: ${custom}`
        : custom || this.selectedTodo;

    if (!value) {
      this.error = 'Select a To Do option or enter custom text.';
      return;
    }

    this.savingTodo = true;
    this.error = '';
    this.todoMessage = '';
    const { error } = await this.supabase.client
      .from('election')
      .update({ todo: value })
      .in('id', this.selected.electionIds);
    this.savingTodo = false;
    if (error) {
      this.error = error.message;
      return;
    }
    const count = this.selected.electionIds.length;
    this.selectedTodo = '';
    this.todoCustom = '';
    this.todoMessage = count > 1 ? `Saved across ${count} units.` : 'Saved.';
    await this.load();
  }

  async clearTodo() {
    if (!this.selected || !this.selected.electionIds.length) return;
    this.savingTodo = true;
    this.error = '';
    this.todoMessage = '';
    const { error } = await this.supabase.client
      .from('election')
      .update({ todo: null })
      .in('id', this.selected.electionIds);
    this.savingTodo = false;
    if (error) {
      this.error = error.message;
      return;
    }
    this.selectedTodo = '';
    this.todoCustom = '';
    this.todoMessage = 'To Do cleared.';
    await this.load();
  }
}
