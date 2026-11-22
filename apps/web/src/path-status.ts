import {
  cachedPathEstimate,
  contributionStatus,
  ledgerForPath,
  storePathEstimate,
} from '../../../packages/core/path-attribution';
import type { Event, Snapshot } from '../../../packages/core/types';
import type { PathRequest, PathResponse } from './path-status.worker';

// Share one copy of each required transaction between visible variants. Chunking
// keeps a dense route from serializing a whole case in a single UI task.
export class PathStatus {
  private worker?: Worker;
  private sent = new Set<string>();
  private computing = new WeakMap<Event[], Promise<string>>();
  private closed = false;
  private sequence = 0;
  private pending = new Map<
    number,
    { path: Event[]; resolve: (s: string) => void; reject: (e: Error) => void }
  >();
  constructor(private s: Snapshot) {}

  private post(data: PathRequest) {
    this.worker!.postMessage(data);
  }
  close() {
    this.closed = true;
    this.worker?.terminate();
    for (const job of this.pending.values()) job.reject(Error('Path calculation closed'));
    this.pending.clear();
  }
  status(path: Event[]): Promise<string> {
    const cached = cachedPathEstimate(this.s, path);
    if (cached) return Promise.resolve(contributionStatus(cached));
    const existing = this.computing.get(path);
    if (existing) return existing;
    const work = this.calculate(path).finally(() => this.computing.delete(path));
    this.computing.set(path, work);
    return work;
  }

  private async calculate(path: Event[]): Promise<string> {
    if (this.closed) throw Error('Path calculation closed');
    if (!this.worker) {
      this.worker = new Worker(new URL('./path-status.worker.ts', import.meta.url), {
        type: 'module',
      });
      this.worker.onmessage = ({ data }: MessageEvent<PathResponse>) => {
        const job = this.pending.get(data.request);
        if (!job) return;
        this.pending.delete(data.request);
        if ('error' in data) job.reject(Error(data.error));
        else job.resolve(contributionStatus(storePathEstimate(this.s, job.path, data.rows)));
      };
      this.worker.onerror = () => this.close();
      this.post({ type: 'settings', coverage: this.s.coverage, days: this.s.days });
    }
    const ledger = ledgerForPath(this.s, path);
    for (let i = 0; i < ledger.length; i += 16) {
      if (this.closed) throw Error('Path calculation closed');
      const fresh = ledger.slice(i, i + 16).filter((t) => !this.sent.has(t.signature));
      if (!fresh.length) continue;
      this.post({
        type: 'evidence',
        transactions: fresh.map((tx) => ({
          ...tx,
          actions: tx.actions
            .filter((a) => a.swap)
            .map((a) => ({ ...a, accounts: {}, args: {}, eventIds: [] })),
        })),
      });
      fresh.forEach((tx) => this.sent.add(tx.signature));
      if (i + 16 < ledger.length) await new Promise((resolve) => setTimeout(resolve, 0));
    }
    if (this.closed) throw Error('Path calculation closed');
    const request = ++this.sequence;
    return new Promise((resolve, reject) => {
      this.pending.set(request, { path, resolve, reject });
      this.post({
        type: 'calculate',
        request,
        signatures: ledger.map((t) => t.signature),
        ids: path.map((e) => e.id),
        rootAmount: path[0].amount,
      });
    });
  }
}
