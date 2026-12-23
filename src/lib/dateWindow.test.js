import { describe, it, expect } from 'vitest';
import { inDateWindow } from './dateWindow';

const now = new Date(2026, 11, 21).getTime();

describe('inDateWindow', () => {
  it('counts back from now, and by calendar year', () => {
    expect(inDateWindow('2026-12-01', '30', now)).toBe(true);
    expect(inDateWindow('2026-10-22', '30', now)).toBe(false);
    expect(inDateWindow('2026-10-22', '90', now)).toBe(true);
    expect(inDateWindow('2026-02-01', 'year', now)).toBe(true);
    expect(inDateWindow('2025-12-30', 'year', now)).toBe(false);
  });

  it('keeps an undated document out of every window but "Any time"', () => {
    expect(inDateWindow(null, 'all', now)).toBe(true);
    expect(inDateWindow(null, '30', now)).toBe(false);
    expect(inDateWindow('not a date', 'year', now)).toBe(false);
  });
});
