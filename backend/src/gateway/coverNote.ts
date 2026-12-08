import crypto from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PDFDocument, rgb, StandardFonts, type PDFFont, type PDFPage } from 'pdf-lib';

import { config } from '../config.js';
import type { GatewayRequest } from './types.js';
import { DOCUMENT_LABELS, DOCUMENT_KEYS } from './types.js';

/** Cover notes are kept outside the public /uploads folder: they are served only through a signed URL. */
export const DEFAULT_COVER_NOTE_DIR = fileURLToPath(new URL('../../data/cover-notes/', import.meta.url));
const SECRET_FILE = fileURLToPath(new URL('../../data/download-secret', import.meta.url));

export const COVER_NOTE_VALID_DAYS = 30;

export const coverNoteNo = (requestNo: string) => `CN-${requestNo}`;

/**
 * Secret for signed download URLs: GATEWAY_DOWNLOAD_SECRET from .env.local, else one generated once
 * and kept in backend/data/ (gitignored), so links written to WorkHub24 cards keep working after a restart.
 */
export function downloadSecret(env: Record<string, string | undefined> = process.env, file = SECRET_FILE): string {
  if (env.GATEWAY_DOWNLOAD_SECRET) return env.GATEWAY_DOWNLOAD_SECRET;
  if (existsSync(file)) return readFileSync(file, 'utf8').trim();
  const secret = crypto.randomBytes(32).toString('hex');
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, secret, { mode: 0o600 });
  return secret;
}

export interface CoverNoteInput {
  request: GatewayRequest;
  coverStart: string;
  issuedAt: string;
}

const latin1 = (s: string) => s.replace(/[^\x20-\x7E\xA0-\xFF]/g, '?');

const lkr = (n: number | null | undefined) => (n === null || n === undefined ? 'Third-party liability' : `LKR ${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const longDate = (isoDate: string) => new Date(`${isoDate.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/** The cover note's last day: 30 days from cover start, inclusive. */
export const coverNoteValidUntil = (coverStart: string) => addDays(coverStart, COVER_NOTE_VALID_DAYS - 1);

/** One-page A4 cover note. */
export async function renderCoverNotePdf({ request: r, coverStart, issuedAt }: CoverNoteInput): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`Cover note ${coverNoteNo(r.requestNo)}`);
  pdf.setAuthor('Aitken Spence Insurance Brokers');
  const page = pdf.addPage([595.28, 841.89]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const navy = rgb(0.0, 0.22, 0.44);
  const muted = rgb(0.36, 0.4, 0.47);
  const left = 48;
  const width = page.getWidth() - left * 2;
  let y = page.getHeight() - 56;

  // Standard PDF fonts are Latin-1 only: anything else (e.g. Sinhala or Tamil names) prints as "?".
  const text = (p: PDFPage, s: string, x: number, yy: number, f: PDFFont, size: number, color = rgb(0.08, 0.13, 0.24)) =>
    p.drawText(latin1(s), { x, y: yy, font: f, size, color });

  // Header
  page.drawRectangle({ x: 0, y: y - 20, width: page.getWidth(), height: 76, color: navy });
  text(page, 'Aitken Spence Insurance Brokers', left, y + 22, bold, 16, rgb(1, 1, 1));
  text(page, 'Insurance Brokers Gateway · Motor', left, y + 4, font, 10, rgb(0.85, 0.9, 0.97));
  const title = 'COVER NOTE';
  text(page, title, left + width - bold.widthOfTextAtSize(title, 18), y + 18, bold, 18, rgb(1, 1, 1));
  const cn = coverNoteNo(r.requestNo);
  text(page, cn, left + width - font.widthOfTextAtSize(cn, 10), y + 2, font, 10, rgb(0.85, 0.9, 0.97));
  y -= 56;

  const section = (label: string) => {
    y -= 8;
    text(page, label.toUpperCase(), left, y, bold, 9, muted);
    y -= 6;
    page.drawLine({ start: { x: left, y }, end: { x: left + width, y }, thickness: 0.6, color: rgb(0.85, 0.87, 0.9) });
    y -= 16;
  };
  const row = (k: string, v: string) => {
    text(page, k, left, y, font, 10, muted);
    // Long values wrap at the right column.
    const words = latin1(v).split(' ');
    let line = '';
    const colX = left + 170;
    const colW = width - 170;
    for (const w of words) {
      const next = line ? `${line} ${w}` : w;
      if (bold.widthOfTextAtSize(next, 10) > colW && line) {
        text(page, line, colX, y, bold, 10);
        y -= 14;
        line = w;
      } else line = next;
    }
    text(page, line, colX, y, bold, 10);
    y -= 18;
  };

  section('Cover');
  row('Cover note number', cn);
  row('Request number', r.requestNo);
  row('Insurer', r.quote.insurerName);
  row('Cover starts', longDate(coverStart));
  row('Valid until', `${longDate(coverNoteValidUntil(coverStart))} (${COVER_NOTE_VALID_DAYS} days)`);
  row('Issued', `${longDate(issuedAt)} by Aitken Spence Insurance Brokers`);

  section('Insured');
  row('Customer', r.customer.name);
  row(r.policyType === 'Corporate' ? 'Business registration No' : 'NIC', r.customer.nic);
  row('Address', r.customer.address);
  row('Interested party', [r.partnerName, r.branch].filter(Boolean).join(' · ') || '—');

  section('Vehicle');
  row('Make and model', `${r.vehicle.make} ${r.vehicle.model} (${r.vehicle.year})`);
  row('Registration No', r.vehicle.registrationNo || 'Not yet registered');
  row('Chassis No', r.vehicle.chassisNo);
  row('Usage', r.vehicle.usage);

  section('Plan');
  row('Plan', r.quote.planName);
  row('Add-on covers', r.quote.addOns.length ? r.quote.addOns.map((a) => a.name).join(', ') : 'None');
  row('Sum insured', lkr(r.quote.sumInsured));
  row('Annual premium incl. taxes', lkr(r.referral?.revisedPremium ?? r.quote.final));

  section('Subject to the documents listed below');
  for (const key of DOCUMENT_KEYS) {
    page.drawRectangle({ x: left, y: y - 2, width: 9, height: 9, borderColor: navy, borderWidth: 1 });
    text(page, DOCUMENT_LABELS[key], left + 18, y, font, 10);
    y -= 18;
  }
  y -= 6;
  const note = [
    `This cover note is valid for ${COVER_NOTE_VALID_DAYS} days from the cover start date, subject to the documents above being`,
    `received and to the terms, conditions and exclusions of ${r.quote.insurerName}'s ${r.quote.planName} policy.`,
    'The policy schedule replaces this cover note once it is issued.'
  ];
  for (const line of note) {
    text(page, line, left, y, font, 9, muted);
    y -= 13;
  }

  text(page, 'System generated by the Insurance Brokers Gateway. No signature is required.', left, 40, font, 8, muted);
  return pdf.save();
}

/** Stores cover note PDFs and signs their download URLs. */
export class CoverNoteStore {
  constructor(
    private readonly dir = DEFAULT_COVER_NOTE_DIR,
    private readonly publicUrl = config.BACKEND_PUBLIC_URL,
    private readonly secret = downloadSecret()
  ) {}

  fileName(requestNo: string) {
    return `${coverNoteNo(requestNo)}.pdf`.replace(/[^A-Za-z0-9._-]/g, '_');
  }

  signature(fileName: string) {
    return crypto.createHmac('sha256', this.secret).update(`cover-note:${fileName}`).digest('base64url');
  }

  /** Signed download URL served by GET /api/cover-notes/:file?sig=… (no session needed). */
  url(fileName: string) {
    return `${this.publicUrl.replace(/\/+$/, '')}/api/cover-notes/${encodeURIComponent(fileName)}?sig=${this.signature(fileName)}`;
  }

  verify(fileName: string, sig: string) {
    if (!/^[A-Za-z0-9._-]+\.pdf$/.test(fileName)) return false;
    const expected = Buffer.from(this.signature(fileName));
    const given = Buffer.from(String(sig));
    return expected.length === given.length && crypto.timingSafeEqual(expected, given);
  }

  async save(requestNo: string, pdf: Uint8Array): Promise<{ fileName: string; url: string }> {
    const fileName = this.fileName(requestNo);
    mkdirSync(this.dir, { recursive: true });
    await writeFile(path.join(this.dir, fileName), pdf);
    return { fileName, url: this.url(fileName) };
  }

  async read(fileName: string): Promise<Buffer | null> {
    const file = path.join(this.dir, path.basename(fileName));
    return existsSync(file) ? readFile(file) : null;
  }
}
