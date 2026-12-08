const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** 252875 -> "252,875.00" */
export const money = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** 252875 -> "252,875" */
export const whole = (n: number) => Math.round(n).toLocaleString('en-US');
export const lkr = (n: number) => `LKR ${money(n)}`;

/** Sri Lanka local parts of an ISO time. */
function lk(iso: string) {
  const d = new Date(new Date(iso).getTime() + 5.5 * 3600_000);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate(), hh: String(d.getUTCHours()).padStart(2, '0'), mm: String(d.getUTCMinutes()).padStart(2, '0'), ymd: d.toISOString().slice(0, 10) };
}

/** "4 Dec 2026" (ISO date or date-time). */
export function dateLong(iso?: string) {
  if (!iso) return '—';
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
    const [y, m, d] = iso.split('-').map(Number);
    return `${d} ${MONTHS[m - 1]} ${y}`;
  }
  const p = lk(iso);
  return `${p.d} ${MONTHS[p.m]} ${p.y}`;
}

/** "4 Dec 2026, 10:12" */
export function dateTime(iso?: string) {
  if (!iso) return '—';
  const p = lk(iso);
  return `${p.d} ${MONTHS[p.m]} ${p.y}, ${p.hh}:${p.mm}`;
}

/** "10:41" */
export const timeOf = (iso?: string) => (iso ? `${lk(iso).hh}:${lk(iso).mm}` : '');

/** "Today, 10:26" / "Yesterday, 16:05" / "3 Dec 2026" */
export function updated(iso: string, now = new Date()) {
  const p = lk(iso);
  const t = lk(now.toISOString());
  if (p.ymd === t.ymd) return `Today, ${p.hh}:${p.mm}`;
  const y = lk(new Date(now.getTime() - 86_400_000).toISOString());
  if (p.ymd === y.ymd) return `Yesterday, ${p.hh}:${p.mm}`;
  return dateLong(iso);
}

/** "4 Dec, 09:12" */
export function shortDateTime(iso?: string) {
  if (!iso) return '—';
  const p = lk(iso);
  return `${p.d} ${MONTHS[p.m]}, ${p.hh}:${p.mm}`;
}

/** Initials for avatars: "Kasun Perera" -> "KP". */
export const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('');

/** Hours and minutes since a time: "26h open" / "32m open". */
export function openFor(iso: string, now = new Date()) {
  const mins = Math.max(0, Math.round((now.getTime() - new Date(iso).getTime()) / 60000));
  if (mins < 60) return `${mins}m open`;
  const h = Math.floor(mins / 60);
  if (h < 48) return `${h}h ${mins % 60 ? `${mins % 60}m ` : ''}open`.replace(' open', ' open');
  return `${Math.floor(h / 24)} days open`;
}

export const fileSize = (bytes: number) => (bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1000))} KB`);
export const extOf = (name: string) => (name.split('.').pop() ?? '').toUpperCase().slice(0, 4);

export const todayIso = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
