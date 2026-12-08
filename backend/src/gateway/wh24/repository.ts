import type { GatewayWh24Config, ViewKey } from './gatewayConfig.js';
import type { Wh24Rest } from './rest.js';

export const VIEW_TTL_MS = 30_000;

/** Which view shows each datastore, so a write can drop exactly the cached view it changed. */
export const SOURCE_VIEW: Record<string, ViewKey> = {
  ds_request: 'requests',
  ds_quote: 'quotes',
  ds_policy: 'policies',
  ds_pricing_version: 'pricingVersions',
  ds_audit_log: 'auditLog',
  ds_insurer: 'insurers',
};

type Row = Record<string, unknown>;

/**
 * Loads each WorkHub24 view at most once per 30 seconds (concurrent callers share one request) and
 * hands back every row. Rows are raw and UNFILTERED: callers must filter them in memory
 * (gateway/filters.ts) before anything leaves the backend. Failed loads are not cached.
 */
export class ViewRepository {
  private readonly cache = new Map<ViewKey, { at: number; rows: Promise<Row[]> }>();
  readonly loads: ViewKey[] = [];

  constructor(
    private readonly rest: Wh24Rest,
    private readonly cfg: GatewayWh24Config,
    private readonly options: { ttlMs?: number; now?: () => number } = {}
  ) {}

  private now() {
    return this.options.now?.() ?? Date.now();
  }

  rows(view: ViewKey): Promise<Row[]> {
    const hit = this.cache.get(view);
    if (hit && this.now() - hit.at < (this.options.ttlMs ?? VIEW_TTL_MS)) return hit.rows;
    this.loads.push(view);
    const rows = this.rest.view(this.cfg.views[view]);
    this.cache.set(view, { at: this.now(), rows });
    rows.catch(() => {
      if (this.cache.get(view)?.rows === rows) this.cache.delete(view);
    });
    return rows;
  }

  query(view: ViewKey, placeholders: Record<string, string>): Promise<Row[]> {
    this.loads.push(view);
    return this.rest.view(this.cfg.views[view], placeholders);
  }

  /** Drop the cached view of a datastore or workflow (or a view key) after the backend wrote to it. */
  invalidate(...sources: string[]): void {
    for (const source of sources) {
      const view = SOURCE_VIEW[source] ?? (source as ViewKey);
      this.cache.delete(view);
    }
  }
}
