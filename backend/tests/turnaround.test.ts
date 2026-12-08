import { describe, expect, it } from 'vitest';

import { averageTurnaroundMinutes, formatTurnaround } from '../src/gateway/turnaround.js';
import { normalizeUsage, workbookUsage } from '../src/gateway/pricing/motorRating.js';

describe('average turnaround', () => {
  const at = (min: number) => new Date(Date.UTC(2026, 11, 8, 4, 0) + min * 60_000).toISOString();
  it('is the mean minutes from request to cover note, counting only requests with a cover note', () => {
    const rows = [
      { createdAt: at(0), coverNote: { no: 'CN-1', url: '', at: at(4) } },
      { createdAt: at(10), coverNote: { no: 'CN-2', url: '', at: at(16) } },
      { createdAt: at(20) }
    ];
    expect(averageTurnaroundMinutes(rows)).toBe(5);
    expect(averageTurnaroundMinutes([{ createdAt: at(0) }])).toBeNull();
  });
  it('shows minutes up to 90, then hours', () => {
    expect(formatTurnaround(5)).toBe('5 min');
    expect(formatTurnaround(90)).toBe('90 min');
    expect(formatTurnaround(150)).toBe('2.5 hours');
    expect(formatTurnaround(60 * 1)).toBe('60 min');
    expect(formatTurnaround(null)).toBe('—');
  });
});

describe('usage', () => {
  it('reads stored "Business" as Hiring and rates Hiring and Rent as the workbook\'s Commercial', () => {
    expect(normalizeUsage('Business')).toBe('Hiring');
    expect(normalizeUsage('Rent')).toBe('Rent');
    expect(normalizeUsage('Other')).toBeUndefined();
    expect(workbookUsage('Private')).toBe('Private');
    expect(workbookUsage('Hiring')).toBe('Commercial');
    expect(workbookUsage('Rent')).toBe('Commercial');
  });
});
