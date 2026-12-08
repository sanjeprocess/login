import { useId, useState, type CSSProperties, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { C, chipC, I, TONES, type Tone } from './theme';

/*
 * The design's workspace blocks (tpl-Main): kpi, table, list, minis, chart, kv, timeline, docs,
 * checklist, tiles, form, banner, buttons, toolbar, text, placeholder. Specs use the same helper
 * names as COMP.Main.renderVals (kpi(), tbl(), lst(), R(), B(), C(), S() ...), so a screen reads
 * like its SC['<screen-id>'] entry. "to" is a route path (or a design screen id, see SCREEN_ROUTES).
 */

export function Icon({ d, size = 19, sw = 1.8, color = 'currentColor', style }: { d: string; size?: number; sw?: number; color?: string; style?: CSSProperties }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={sw} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flex: 'none', ...style }}>
      <path d={d} />
    </svg>
  );
}

export function Chip({ s, dot = true }: { s: string; dot?: boolean }) {
  const [bg, fg] = chipC(s);
  return (
    <span className="ibg-chip" style={{ background: bg, color: fg }}>
      {dot && <i style={{ background: fg }} />}
      {s}
    </span>
  );
}

export function Seg({ options, value, onChange, label, className = '' }: { options: string[]; value: number; onChange: (i: number) => void; label: string; className?: string }) {
  return (
    <div role="group" aria-label={label} className={`ibg-seg ${className}`}>
      {options.map((o, i) => (
        <button key={o} type="button" aria-pressed={i === value} onClick={() => onChange(i)}>{o}</button>
      ))}
    </div>
  );
}

/** Design screen ids (SC keys) -> routes, so ported static screens link like the prototype. */
export const SCREEN_ROUTES: Record<string, string> = {
  'p-home': '/p/home', 'p-requests': '/p/requests', 'p-policies': '/p/policies', 'p-dashboard': '/p/dashboard', 'Q04-Product.dc.html': '/quote',
  'i-home': '/i/home', 'i-referral': '/i/referrals', 'i-binding': '/i/bindings', 'i-binding-approve': '/i/bindings', 'i-upload': '/i/uploads', 'i-policies': '/i/policies',
  'a-overview': '/a/overview', 'a-queue': '/a/queue', 'a-exceptions': '/a/exceptions', 'a-desk-new': '/a/desk-new', 'a-desk-case': '/a/desk-case', 'a-customers': '/a/customers',
  'a-customer': '/a/customer', 'a-policies': '/a/policies', 'a-payments': '/a/payments', 'a-claims': '/a/claims', 'a-claim': '/a/claim', 'a-reports': '/a/reports',
  'a-users': '/a/users', 'a-user-edit': '/a/user-edit', 'a-partners': '/a/partners', 'a-plans': '/a/plans', 'a-pricing': '/a/pricing', 'a-audit': '/a/audit',
  'd-request-asib': '/a/queue', 'd-request-partner': '/p/requests', 'd-request-insurer': '/i/bindings',
};
const route = (to?: string | null) => (to ? SCREEN_ROUTES[to] ?? to : undefined);

function useGo() {
  const navigate = useNavigate();
  return (to?: string | null) => {
    const r = route(to);
    if (r) navigate(r);
  };
}

// ---------- spec types ----------

export type Cell =
  | string
  | number
  | null
  | undefined
  | { link: string; to?: string | null }
  | { btn: string; to?: string | null; onClick?: () => void }
  | { chip: string }
  | { chips: string[] }
  | { v: string; sub?: string; b?: boolean };

export type Col = string | [string, 'r'];
export interface ListItem { av: string; t: string; s: string; v?: string; chip?: string; to?: string | null; vs?: string; bar?: string }
export type KvValue = ReactNode | { chip: string };
export type KvItem = [string, KvValue, ('big' | undefined)?];

export interface FieldSpec {
  id: string;
  label: string;
  v?: string;
  ph?: string;
  type?: string;
  pre?: string;
  hint?: string;
  full?: boolean;
  ro?: boolean;
  seg?: string[];
  on?: number | boolean;
  select?: boolean;
  opts?: string[];
  area?: boolean;
  toggle?: boolean;
  s?: string;
  upload?: boolean;
  file?: string;
  ext?: string;
}

type Base = { span?: number; title?: string; sub?: string; seg?: string[]; segOn?: number; link?: string; linkTo?: string | null; hasHead?: boolean; key?: string };
export type Block =
  | (Base & { kind: 'kpi'; label: string; value: string; note: string; icon: string; tone: Tone })
  | (Base & { kind: 'table'; cols: Col[]; rows: Cell[][]; minW?: string; foot?: string; empty?: string })
  | (Base & { kind: 'list'; items: ListItem[]; empty?: string })
  | (Base & { kind: 'minis'; items: [string, string, string, string?][] })
  | (Base & { kind: 'chart'; series: number[][]; names: string[]; max: number; yl: string[]; xl: string[]; tip: number; tipLabel: string; tipValue: string })
  | (Base & { kind: 'kv'; items: KvItem[]; kvMin?: string })
  | (Base & { kind: 'timeline'; items: [string, string, 'done' | 'now' | 'next'][] })
  | (Base & { kind: 'docs'; items: [string, string, string, string, (() => void)?][] })
  | (Base & { kind: 'checklist'; items: [string, string, boolean, string?][] })
  | (Base & { kind: 'tiles'; items: [string, string, string][]; on?: number })
  | (Base & { kind: 'form'; fields: FieldSpec[] })
  | (Base & { kind: 'banner'; tone: 'info' | 'warn' | 'error' | 'ok'; text: string; btn?: string })
  | (Base & { kind: 'buttons'; items: [string, (string | null | (() => void))?, ('primary' | 'danger')?, boolean?][]; justify?: string })
  | (Base & { kind: 'toolbar'; search: string; chips: [string, (number | boolean)?, boolean?][] })
  | (Base & { kind: 'text'; items: string[] })
  | (Base & { kind: 'placeholder'; text: string })
  | (Base & { kind: 'custom'; node: ReactNode; card?: boolean });

// Helpers with the design's names and argument order.
export const kpi = (label: string, value: string, note: string, icon: string, tone: Tone = 'blue', span = 3): Block => ({ kind: 'kpi', label, value, note, icon, tone, span });
export const tbl = (title: string, sub: string, cols: Col[], rows: Cell[][], o: Partial<Base & { minW: string; foot: string; empty: string }> = {}): Block => ({ kind: 'table', title, sub, cols, rows, span: 12, ...o });
export const lst = (title: string, sub: string, items: ListItem[], o: Partial<Base & { empty: string }> = {}): Block => ({ kind: 'list', title, sub, items, span: 6, ...o });
export const kv = (title: string, items: KvItem[], o: Partial<Base & { kvMin: string }> = {}): Block => ({ kind: 'kv', title, items, span: 4, ...o });
export const tl = (title: string, items: [string, string, 'done' | 'now' | 'next'][], o: Partial<Base> = {}): Block => ({ kind: 'timeline', title, items, span: 5, ...o });
export const docs = (title: string, items: [string, string, string, string, (() => void)?][], o: Partial<Base> = {}): Block => ({ kind: 'docs', title, items, span: 7, ...o });
export const form = (title: string, sub: string, fields: FieldSpec[], o: Partial<Base> = {}): Block => ({ kind: 'form', title, sub, fields, span: 12, ...o });
export const chk = (title: string, sub: string, items: [string, string, boolean, string?][], o: Partial<Base> = {}): Block => ({ kind: 'checklist', title, sub, items, span: 6, ...o });
export const ban = (tone: 'info' | 'warn' | 'error' | 'ok', title: string, text: string, o: Partial<Base & { btn: string }> = {}): Block => ({ kind: 'banner', tone, title, text, span: 12, ...o });
export const btns = (items: [string, (string | null | (() => void))?, ('primary' | 'danger')?, boolean?][], o: Partial<Base & { justify: string }> = {}): Block => ({ kind: 'buttons', items, span: 12, ...o });
export const bar = (search: string, chips: [string, (number | boolean)?, boolean?][], seg: [string[], number] | null, o: Partial<Base> = {}): Block => ({ kind: 'toolbar', search, chips, seg: seg?.[0], segOn: seg?.[1], span: 12, ...o });
export const chart = (title: string, sub: string, o: Omit<Extract<Block, { kind: 'chart' }>, 'kind' | 'title' | 'sub'>): Block => ({ kind: 'chart', title, sub, span: 12, ...o });
export const custom = (node: ReactNode, o: Partial<Base & { card: boolean }> = {}): Block => ({ kind: 'custom', node, span: 12, card: true, ...o });
export const R = (link: string, to?: string | null): Cell => ({ link, to });
export const B = (btn: string, to?: string | null | (() => void)): Cell => (typeof to === 'function' ? { btn, onClick: to } : { btn, to });
export const Cc = (chip: string): { chip: string } => ({ chip });
export const S = (v: string, sub = '', b = false): Cell => ({ v, sub, b });
export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// ---------- renderers ----------

function CellView({ x, right }: { x: Cell; right: boolean }) {
  const go = useGo();
  if (x === null || x === undefined || typeof x !== 'object') return <>{x ?? ''}</>;
  if ('chip' in x) return <Chip s={x.chip} />;
  if ('link' in x) {
    const href = route(x.to);
    return href ? <a className="ibg-link" href={href} onClick={(e) => { e.preventDefault(); go(href); }}>{x.link}</a> : <span className="ibg-link">{x.link}</span>;
  }
  if ('btn' in x) return <button type="button" className="ibg-cell-btn" onClick={() => (x.onClick ? x.onClick() : go(x.to))}>{x.btn}</button>;
  if ('chips' in x) return <span className="ibg-chips">{x.chips.map((c) => <Chip key={c} s={c} dot={false} />)}</span>;
  return (
    <>
      <span className={x.b ? 'b' : undefined}>{x.v}</span>
      {x.sub && <span className="sub">{x.sub}</span>}
      {right ? null : null}
    </>
  );
}

export function Table({ title, cols, rows, minW, foot, empty }: { title?: string; cols: Col[]; rows: Cell[][]; minW?: string; foot?: string; empty?: string }) {
  const cs = cols.map((c) => (Array.isArray(c) ? { l: c[0], r: true } : { l: c, r: false }));
  return (
    <>
      <div className="ibg-table-wrap">
        <table className="ibg-table" style={{ minWidth: minW ?? '100%' }}>
          {title && <caption className="sr">{title}</caption>}
          <thead>
            <tr>{cs.map((c, i) => <th key={i} scope="col" style={{ textAlign: c.r ? 'right' : 'left' }}>{c.l}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((r, j) => (
              <tr key={j}>
                {r.map((x, i) => {
                  const right = cs[i]?.r ?? false;
                  const isBtn = x !== null && typeof x === 'object' && 'btn' in x;
                  return <td key={i} className={right ? 'r' : undefined} style={isBtn ? { textAlign: 'right' } : undefined}><CellView x={x} right={right} /></td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && <div className="ibg-empty">{empty ?? 'Nothing here yet.'}</div>}
      </div>
      {foot && (
        <div className="ibg-foot">
          <span>{foot}</span>
          <span className="pager"><button type="button" disabled>Previous</button><button type="button" disabled>Next</button></span>
        </div>
      )}
    </>
  );
}

export function ListView({ items, empty }: { items: ListItem[]; empty?: string }) {
  const go = useGo();
  if (!items.length) return <div className="ibg-empty">{empty ?? 'Nothing here yet.'}</div>;
  return (
    <ul className="ibg-list">
      {items.map((it, j) => {
        const [cBg, cFg] = it.chip ? chipC(it.chip) : ['', ''];
        return (
          <li key={j}>
            <span className="ibg-av">{it.av}</span>
            <div className="ibg-list-mid">
              {it.to ? <a className="ibg-list-t" href={route(it.to)} onClick={(e) => { e.preventDefault(); go(it.to); }}>{it.t}</a> : <span className="ibg-list-t" style={{ cursor: 'default' }}>{it.t}</span>}
              <span className="ibg-list-s">{it.s}</span>
              {it.bar && <span className="ibg-bar"><span style={{ width: it.bar, background: j === 0 ? C.blue : j === 1 ? C.menuCount : C.teal }} /></span>}
            </div>
            <div className="ibg-list-right">
              {it.v && <span className="ibg-list-v">{it.v}</span>}
              {it.chip && <span className="ibg-chip" style={{ background: cBg, color: cFg }}><i style={{ background: cFg }} />{it.chip}</span>}
              {it.vs && <span className="ibg-list-vs">{it.vs}</span>}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

export function KvView({ items, min = '160px' }: { items: KvItem[]; min?: string }) {
  return (
    <dl className="ibg-kv" style={{ gridTemplateColumns: `repeat(auto-fit, minmax(min(${min}, 100%), 1fr))` }}>
      {items.map(([k, v, big]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd className={big ? 'big' : undefined}>{v && typeof v === 'object' && 'chip' in (v as object) ? <Chip s={(v as { chip: string }).chip} /> : (v as ReactNode)}</dd>
        </div>
      ))}
    </dl>
  );
}

export function TimelineView({ items }: { items: [string, string, 'done' | 'now' | 'next'][] }) {
  return (
    <ol className="ibg-tl">
      {items.map(([t, s, st], j) => (
        <li key={j}>
          <div className="ibg-tl-rail">
            <span className="ibg-tl-dot" style={{ background: st === 'done' ? C.blue : '#fff', border: st === 'done' ? `2px solid ${C.blue}` : st === 'now' ? `4px solid ${C.teal}` : `2px solid ${C.field}` }} />
            {j < items.length - 1 && <span className="ibg-tl-line" style={{ background: st === 'done' ? C.blue : C.line }} />}
          </div>
          <div className="ibg-tl-text">
            <b style={{ fontWeight: st === 'now' ? 700 : 500, color: st === 'next' ? C.muted : C.navy }}>{t}</b>
            <span>{s}</span>
          </div>
        </li>
      ))}
    </ol>
  );
}

export function DocsView({ items }: { items: [string, string, string, string, (() => void)?][] }) {
  return (
    <ul className="ibg-docs">
      {items.map(([ext, n, m, a, onClick], j) => (
        <li key={j} className="ibg-doc">
          <span className="ibg-ext">{ext}</span>
          <span className="ibg-doc-text"><b>{n}</b><span>{m}</span></span>
          <button type="button" className="ibg-doc-btn" onClick={onClick}>{a}</button>
        </li>
      ))}
    </ul>
  );
}

export function ChecklistView({ items }: { items: [string, string, boolean, string?][] }) {
  return (
    <ul className="ibg-list ibg-check">
      {items.map(([t, s, done, chip], j) => (
        <li key={j}>
          <span className="ibg-check-dot" style={{ background: done ? C.green : '#fff', border: done ? 'none' : `2px solid ${C.field}` }}>
            {done && <Icon d={I.check} size={14} sw={3} color="#fff" />}
          </span>
          <span className="ibg-list-mid"><span style={{ fontSize: 15, fontWeight: 500 }}>{t}</span><span className="ibg-list-s" style={{ whiteSpace: 'normal' }}>{s}</span></span>
          {chip && <Chip s={chip} dot={false} />}
        </li>
      ))}
    </ul>
  );
}

function ChartView({ b }: { b: Extract<Block, { kind: 'chart' }> }) {
  const n = b.series[0].length;
  const pts = (arr: number[]) => arr.map((v, j) => [Math.round((j * 1000) / (n - 1)), Math.round(240 - (v / b.max) * 236)] as const);
  const line = (p: readonly (readonly [number, number])[]) => 'M' + p.map((q) => `${q[0]} ${q[1]}`).join(' L');
  const p1 = pts(b.series[0]);
  const p2 = b.series[1] ? pts(b.series[1]) : null;
  const tp = p1[b.tip];
  return (
    <>
      <div className="ibg-legend">
        <span><i style={{ background: C.blue }} />{b.names[0]}</span>
        {b.names[1] && <span><i style={{ background: C.teal }} />{b.names[1]}</span>}
      </div>
      <div className="ibg-chart">
        <div className="ibg-yl">{b.yl.map((y) => <span key={y}>{y}</span>)}</div>
        <div className="ibg-plot">
          <svg viewBox="0 0 1000 240" preserveAspectRatio="none" width="100%" height="240" aria-hidden="true" style={{ display: 'block' }}>
            <path d="M0 1H1000M0 60H1000M0 120H1000M0 180H1000M0 239H1000" stroke={C.border} strokeWidth="1" vectorEffect="non-scaling-stroke" />
            <path d={`${line(p1)} L1000 240 L0 240 Z`} fill={C.blue} fillOpacity="0.10" />
            {p2 && <path d={line(p2)} fill="none" stroke={C.teal} strokeWidth="2.5" strokeDasharray="6 5" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />}
            <path d={line(p1)} fill="none" stroke={C.blue} strokeWidth="2.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
            <path d={`M${tp[0]} ${tp[1]} V240`} stroke={C.navy} strokeWidth="1" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
          </svg>
          <span className="ibg-tipdot" style={{ left: `${tp[0] / 10}%`, top: `${(tp[1] / 240) * 100}%` }} />
          <div className="ibg-tip" style={{ left: `${tp[0] / 10}%`, top: `${(tp[1] / 240) * 100}%` }}><span>{b.tipLabel}</span><span>{b.tipValue}</span></div>
        </div>
      </div>
      <div className="ibg-xl">{b.xl.map((x) => <span key={x}>{x}</span>)}</div>
    </>
  );
}

// ---------- form fields (controlled when onChange is given) ----------

interface FieldBase { id: string; label: string; full?: boolean; hint?: string; error?: string }

export function TextField(p: FieldBase & { value: string; onChange?: (v: string) => void; type?: string; pre?: string; ph?: string; readOnly?: boolean; inputMode?: 'numeric' | 'decimal' | 'tel' | 'email' | 'text' }) {
  return (
    <div className={`ibg-field${p.full ? ' full' : ''}`}>
      <label htmlFor={p.id} className="ibg-label">{p.label}</label>
      <div className={`ibg-input${p.readOnly ? ' ro' : ''}${p.error ? ' invalid' : ''}`}>
        {p.pre && <span className="ibg-pre">{p.pre}</span>}
        <input
          id={p.id}
          type={p.type ?? 'text'}
          inputMode={p.inputMode}
          placeholder={p.ph}
          readOnly={p.readOnly || !p.onChange}
          aria-invalid={p.error ? true : undefined}
          aria-describedby={p.error || p.hint ? `${p.id}-h` : undefined}
          {...(p.onChange ? { value: p.value, onChange: (e) => p.onChange!(e.target.value) } : { defaultValue: p.value })}
        />
      </div>
      {p.error ? <span id={`${p.id}-h`} className="ibg-err">{p.error}</span> : p.hint ? <span id={`${p.id}-h`} className="ibg-hint">{p.hint}</span> : null}
    </div>
  );
}

export function SelectField(p: FieldBase & { value: string; options: string[]; onChange?: (v: string) => void }) {
  return (
    <div className={`ibg-field${p.full ? ' full' : ''}`}>
      <label htmlFor={p.id} className="ibg-label">{p.label}</label>
      <select id={p.id} className={`ibg-select${p.error ? ' invalid' : ''}`} {...(p.onChange ? { value: p.value, onChange: (e) => p.onChange!(e.target.value) } : { defaultValue: p.value })}>
        {p.options.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
      {p.error ? <span className="ibg-err">{p.error}</span> : p.hint ? <span className="ibg-hint">{p.hint}</span> : null}
    </div>
  );
}

export function AreaField(p: FieldBase & { value: string; onChange?: (v: string) => void; ph?: string; rows?: number }) {
  return (
    <div className={`ibg-field${p.full ? ' full' : ''}`}>
      <label htmlFor={p.id} className="ibg-label">{p.label}</label>
      <textarea id={p.id} rows={p.rows ?? 3} placeholder={p.ph} className={`ibg-area${p.error ? ' invalid' : ''}`} {...(p.onChange ? { value: p.value, onChange: (e) => p.onChange!(e.target.value) } : { defaultValue: p.value })} />
      {p.error ? <span className="ibg-err">{p.error}</span> : p.hint ? <span className="ibg-hint">{p.hint}</span> : null}
    </div>
  );
}

export function SegField(p: FieldBase & { options: string[]; value: number; onChange: (i: number) => void }) {
  return (
    <div className={`ibg-field${p.full ? ' full' : ''}`}>
      <span className="ibg-label">{p.label}</span>
      <Seg options={p.options} value={p.value} onChange={p.onChange} label={p.label} className="lg" />
      {p.error ? <span className="ibg-err">{p.error}</span> : p.hint ? <span className="ibg-hint">{p.hint}</span> : null}
    </div>
  );
}

export function Switch({ on, onToggle, label, disabled }: { on: boolean; onToggle: () => void; label: string; disabled?: boolean }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} className="ibg-switch" onClick={onToggle} disabled={disabled}><i /></button>;
}

export function ToggleField(p: FieldBase & { on: boolean; onToggle: () => void; s?: string }) {
  return (
    <div className={`ibg-field${p.full ? ' full' : ''}`}>
      <div className="ibg-toggle-row">
        <span><b>{p.label}</b><small>{p.s}</small></span>
        <Switch on={p.on} onToggle={p.onToggle} label={p.label} />
      </div>
    </div>
  );
}

export function UploadField(p: FieldBase & { file?: { name: string; size?: string } | null; onFile?: (f: File | null) => void; s?: string; accept?: string }) {
  return (
    <div className={`ibg-field${p.full ? ' full' : ''}`}>
      <span className="ibg-label" id={`${p.id}-l`}>{p.label}</span>
      {p.file ? (
        <div className="ibg-doc">
          <span className="ibg-ext">{(p.file.name.split('.').pop() ?? '').toUpperCase().slice(0, 4)}</span>
          <span className="ibg-doc-text"><b>{p.file.name}</b><span>{p.file.size ?? p.s}</span></span>
          <button type="button" className="ibg-remove" aria-label={`Remove ${p.file.name}`} onClick={() => p.onFile?.(null)}><Icon d={I.x} size={16} sw={2} /></button>
        </div>
      ) : (
        <>
          <label htmlFor={p.id} className={`ibg-drop${p.error ? ' invalid' : ''}`}>
            <Icon d={I.upload} size={22} color={C.blue} />
            <span><b>Choose file or drop it here</b><small>{p.s}</small></span>
          </label>
          <input id={p.id} type="file" className="ibg-file-input" accept={p.accept} aria-labelledby={`${p.id}-l`} onChange={(e) => p.onFile?.(e.target.files?.[0] ?? null)} />
        </>
      )}
      {p.error ? <span className="ibg-err">{p.error}</span> : p.hint ? <span className="ibg-hint">{p.hint}</span> : null}
    </div>
  );
}

/** A static form block from a design FieldSpec (Tier 3 screens): local state only. */
function StaticField({ f, id }: { f: FieldSpec; id: string }) {
  const [seg, setSeg] = useState(typeof f.on === 'number' ? f.on : 0);
  const [on, setOn] = useState(f.on === true);
  const fid = `${id}-${f.id}`;
  if (f.seg) return <SegField id={fid} label={f.label} options={f.seg} value={seg} onChange={setSeg} full={f.full} hint={f.hint} />;
  if (f.toggle) return <ToggleField id={fid} label={f.label} on={on} onToggle={() => setOn(!on)} s={f.s} full={f.full} />;
  if (f.upload) return <UploadField id={fid} label={f.label} file={f.file ? { name: f.file, size: f.s } : null} s={f.s} full={f.full} />;
  if (f.select) return <SelectField id={fid} label={f.label} value={f.v ?? ''} options={f.opts ?? []} full={f.full} hint={f.hint} />;
  if (f.area) return <AreaField id={fid} label={f.label} value={f.v ?? ''} ph={f.ph} full={f.full} hint={f.hint} />;
  return <TextField id={fid} label={f.label} value={f.v ?? ''} type={f.type} pre={f.pre} ph={f.ph} full={f.full} hint={f.hint} readOnly={f.ro} />;
}

const BAN = { info: [C.blueSoft, C.blueDark, I.info], warn: [C.amberSoft, C.amberDark, I.alert], error: [C.redSoft, C.redDark, I.alert], ok: [C.greenSoft, C.greenDark, I.check] } as const;

export function Banner({ tone, title, text, btn, onBtn }: { tone: keyof typeof BAN; title: string; text: ReactNode; btn?: string; onBtn?: () => void }) {
  const [bg, fg, icon] = BAN[tone];
  return (
    <div className="ibg-banner" style={{ background: bg, color: fg }} role={tone === 'error' ? 'alert' : 'status'}>
      <Icon d={icon} size={22} sw={2} />
      <span><b>{title}</b><span>{text}</span></span>
      {btn && <button type="button" style={{ color: fg }} onClick={onBtn}>{btn}</button>}
    </div>
  );
}

export function Card({ span = 12, title, sub, seg, segValue, onSeg, link, linkTo, children, bare, aria, hasHead = true }: {
  span?: number; title?: string; sub?: string; seg?: string[]; segValue?: number; onSeg?: (i: number) => void; link?: string; linkTo?: string | null;
  children: ReactNode; bare?: boolean; aria?: string; hasHead?: boolean;
}) {
  const go = useGo();
  const [localSeg, setLocalSeg] = useState(0);
  const segV = segValue ?? localSeg;
  return (
    <section aria-label={aria ?? title} className={bare ? 'ibg-bare' : 'ibg-card'} style={{ gridColumn: `span ${span}` }}>
      {!bare && hasHead && title && (
        <div className="ibg-head">
          <div className="ibg-head-text">
            <h2>{title}</h2>
            {sub && <p>{sub}</p>}
          </div>
          <div className="ibg-head-tools">
            {seg && <Seg options={seg} value={segV} onChange={onSeg ?? setLocalSeg} label={`${title} view`} />}
            {link && (
              <a className="ibg-outline-link" href={route(linkTo)} onClick={(e) => { e.preventDefault(); go(linkTo); }}>
                {link}<Icon d={I.arrowOut} size={16} sw={2} />
              </a>
            )}
          </div>
        </div>
      )}
      {children}
    </section>
  );
}

export function Toolbar({ search, query, onQuery, chips, chipOn, onChip, seg, segValue, onSeg }: {
  search: string; query?: string; onQuery?: (q: string) => void; chips: { l: string; drop?: boolean }[]; chipOn: (i: number) => boolean; onChip: (i: number) => void;
  seg?: string[]; segValue?: number; onSeg?: (i: number) => void;
}) {
  const id = useId();
  return (
    <div className="ibg-toolbar">
      <label className="ibg-search" htmlFor={id}>
        <Icon d={I.search} size={18} sw={2} color={C.muted} />
        <span className="sr">Search</span>
        <input id={id} type="search" placeholder={search} {...(onQuery ? { value: query ?? '', onChange: (e) => onQuery(e.target.value) } : {})} />
      </label>
      {chips.map((c, i) => (
        <button key={c.l} type="button" className="ibg-chip-btn" aria-pressed={chipOn(i)} onClick={() => onChip(i)}>
          {c.l}{c.drop && <Icon d={I.chevron} size={14} sw={2.2} />}
        </button>
      ))}
      {seg && <Seg options={seg} value={segValue ?? 0} onChange={onSeg ?? (() => undefined)} label="Range" className="white" />}
    </div>
  );
}

function StaticToolbar({ b }: { b: Extract<Block, { kind: 'toolbar' }> }) {
  const [on, setOn] = useState(() => b.chips.map((c) => !!c[1]));
  const [seg, setSeg] = useState(b.segOn ?? 0);
  return <Toolbar search={b.search} chips={b.chips.map((c) => ({ l: c[0], drop: !!c[2] }))} chipOn={(i) => on[i]} onChip={(i) => setOn(on.map((v, j) => (j === i ? !v : v)))} seg={b.seg} segValue={seg} onSeg={setSeg} />;
}

function TilesView({ b }: { b: Extract<Block, { kind: 'tiles' }> }) {
  const [cur, setCur] = useState(b.on ?? 0);
  return (
    <div role="radiogroup" aria-label={b.title} className="ibg-tiles">
      {b.items.map(([t, s, icon], j) => (
        <button key={t} type="button" role="radio" aria-checked={j === cur} className="ibg-tile" onClick={() => setCur(j)}>
          <span className="ibg-tile-icon"><Icon d={icon} size={20} color={C.blue} /></span>
          <b>{t}</b>
          <span>{s}</span>
        </button>
      ))}
    </div>
  );
}

export function ButtonsView({ items, justify }: { items: [string, (string | null | (() => void))?, ('primary' | 'danger')?, boolean?][]; justify?: string }) {
  const go = useGo();
  return (
    <div className="ibg-buttons" style={{ justifyContent: justify ?? 'flex-start' }}>
      {items.map(([l, act, variant, disabled]) => (
        <button key={l} type="button" className={`ibg-btn${variant ? ` ${variant}` : ''}`} disabled={disabled} onClick={() => (typeof act === 'function' ? act() : go(act))}>{l}</button>
      ))}
    </div>
  );
}

export function BlockView({ b, id }: { b: Block; id: string }) {
  const go = useGo();
  const span = b.span ?? 12;
  switch (b.kind) {
    case 'kpi': {
      const [bg, fg] = TONES[b.tone];
      return (
        <Card span={span} hasHead={false} aria={b.label}>
          <div className="ibg-kpi-top">
            <span className="ibg-kpi-label">{b.label}</span>
            <span className="ibg-kpi-icon" style={{ background: bg }}><Icon d={b.icon} size={20} color={fg} /></span>
          </div>
          <span className="ibg-kpi-value">{b.value}</span>
          <span className="ibg-kpi-note" style={{ color: b.tone === 'red' ? C.red : C.muted }}>{b.note}</span>
        </Card>
      );
    }
    case 'toolbar':
      return <Card span={span} bare aria="Filters"><StaticToolbar b={b} /></Card>;
    case 'banner':
      return <Card span={span} bare aria={b.title}><Banner tone={b.tone} title={b.title ?? ''} text={b.text} btn={b.btn} /></Card>;
    case 'buttons':
      return <Card span={span} bare aria="Actions"><ButtonsView items={b.items} justify={b.justify} /></Card>;
    case 'custom':
      return b.card ? <Card span={span} title={b.title} sub={b.sub} hasHead={b.hasHead}>{b.node}</Card> : <Card span={span} bare aria={b.title}>{b.node}</Card>;
    default:
      return (
        <Card span={span} title={b.title} sub={b.sub} seg={b.seg} link={b.link} linkTo={b.linkTo} hasHead={b.hasHead !== false}>
          {b.kind === 'table' && <Table title={b.title} cols={b.cols} rows={b.rows} minW={b.minW} foot={b.foot} empty={b.empty} />}
          {b.kind === 'list' && <ListView items={b.items} empty={b.empty} />}
          {b.kind === 'minis' && (
            <div className="ibg-minis">
              {b.items.map(([v, l, s, to]) => (
                <a key={l} className="ibg-mini" href={route(to)} onClick={(e) => { e.preventDefault(); go(to); }}>
                  <b>{v}</b>
                  <Chip s={l} />
                  <span>{s}</span>
                </a>
              ))}
            </div>
          )}
          {b.kind === 'chart' && <ChartView b={b} />}
          {b.kind === 'kv' && <KvView items={b.items} min={b.kvMin} />}
          {b.kind === 'timeline' && <TimelineView items={b.items} />}
          {b.kind === 'docs' && <DocsView items={b.items} />}
          {b.kind === 'checklist' && <ChecklistView items={b.items} />}
          {b.kind === 'tiles' && <TilesView b={b} />}
          {b.kind === 'form' && <div className="ibg-form">{b.fields.map((f) => <StaticField key={f.id} f={f} id={id} />)}</div>}
          {b.kind === 'text' && <div className="ibg-text">{b.items.map((p) => <p key={p}>{p}</p>)}</div>}
          {b.kind === 'placeholder' && <div className="ibg-placeholder"><b>Screen content area</b><span className="ibg-hint">{b.text}</span></div>}
        </Card>
      );
  }
}

export function Blocks({ blocks, screen }: { blocks: Block[]; screen: string }) {
  return (
    <main className="ibg-grid">
      {blocks.map((b, i) => <BlockView key={b.key ?? `${screen}-${i}`} b={b} id={`${screen}-${i}`} />)}
    </main>
  );
}
