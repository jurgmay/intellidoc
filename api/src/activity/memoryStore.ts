import { ConflictError } from '../errors.js';
import type { ActivityRow, CollectingJob, ActivityStore, InboxItem, InboxReader } from './types.js';

export class MemoryActivityStore implements ActivityStore {
  rows: ActivityRow[] = [];
  customers: Record<string, string> = {};
  prio: string[] = [];
  waiting: CollectingJob[] = [];
  async collecting(): Promise<CollectingJob[]> { return this.waiting; }
  async startCollecting(key: string): Promise<boolean> { const j = this.waiting.find((w) => w.key === key); if (j) j.starting = true; return !!j; }
  async priorities(): Promise<string[]> { return [...this.prio]; }
  async prioritise(baseName: string): Promise<void> { if (!this.prio.includes(baseName)) this.prio.push(baseName); }
  async unprioritise(baseName: string): Promise<void> { this.prio = this.prio.filter((p) => p !== baseName); }
  async fileCustomers(): Promise<Record<string, string>> { return this.customers; }
  async running(): Promise<ActivityRow[]> { return this.rows.filter((r) => r.state === 'Running'); }
  async get(id: number): Promise<ActivityRow | null> { return this.rows.find((r) => r.id === id) ?? null; }
  async dismiss(id: number): Promise<void> { const r = this.rows.find((x) => x.id === id); if (r && r.state === 'Failed') r.state = 'Abandoned'; }
  async recent(limit: number): Promise<ActivityRow[]> { return this.rows.filter((r) => r.state !== 'Running').sort((a, b) => b.id - a.id).slice(0, limit); }
}
export class MemoryInboxReader implements InboxReader {
  reason: string | null = null; items: InboxItem[] = [];
  async unavailable(): Promise<string | null> { return this.reason; }
  async list(): Promise<InboxItem[]> { return this.items; }
  restored: { name: string; withPartner: boolean }[] = []; failedHas: string[] = [];
  async restoreFailed(name: string, withPartner: boolean): Promise<string[]> {
    if (!this.failedHas.includes(name)) throw new ConflictError(`${name} is not in the failed folder.`);
    this.restored.push({ name, withPartner });
    return [name];
  }
}
