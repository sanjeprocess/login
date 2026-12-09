import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type SidecarKind = 'request' | 'policy' | 'version';

/**
 * The full compact JSON of each request, policy and pricing version, kept by the backend. WorkHub24 text fields
 * reject long values (a 1,500-character requestJson was rejected on both the ds_request row and the WF-01 card),
 * so WorkHub24 keeps the mapped columns (and the JSON when it fits) and the backend keeps the whole record here.
 * With a directory it is one file per record (backend/data/wh24-json, gitignored); without one it is in memory.
 */
export class JsonSidecar {
  private readonly memory = new Map<string, string>();

  constructor(private readonly dir?: string) {}

  private file(kind: SidecarKind, key: string) {
    return join(this.dir!, kind, `${encodeURIComponent(key)}.json`);
  }

  put(kind: SidecarKind, key: string, json: string): void {
    if (!key) return;
    if (!this.dir) {
      this.memory.set(`${kind}:${key}`, json);
      return;
    }
    mkdirSync(join(this.dir, kind), { recursive: true });
    writeFileSync(this.file(kind, key), json);
  }

  get(kind: SidecarKind, key: string | undefined): string | undefined {
    if (!key) return undefined;
    if (!this.dir) return this.memory.get(`${kind}:${key}`);
    const file = this.file(kind, key);
    return existsSync(file) ? readFileSync(file, 'utf8') : undefined;
  }
}
