import type { GatewayRequest } from './types.js';

/**
 * Average turnaround: mean minutes from a request's creation to its cover note, counting only
 * requests that have a cover note. Null when none do.
 */
export function averageTurnaroundMinutes(requests: Pick<GatewayRequest, 'createdAt' | 'coverNote'>[]): number | null {
  const spans = requests
    .filter((r) => r.coverNote?.at)
    .map((r) => (new Date(r.coverNote!.at).getTime() - new Date(r.createdAt).getTime()) / 60_000)
    .filter((m) => Number.isFinite(m) && m >= 0);
  if (!spans.length) return null;
  return spans.reduce((s, m) => s + m, 0) / spans.length;
}

/** "5 min" up to 90 minutes, then hours ("2.5 hours"); "—" when there is nothing to average. */
export function formatTurnaround(minutes: number | null): string {
  if (minutes === null) return '—';
  if (minutes <= 90) return `${Math.max(0, Math.round(minutes))} min`;
  const hours = Math.round((minutes / 60) * 10) / 10;
  return `${hours} hour${hours === 1 ? '' : 's'}`;
}
