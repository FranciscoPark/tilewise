import { describe, expect, it } from 'vitest';
import { STANDARD_RULES, analyzeSet, isValidSet } from '../index.ts';

const R = STANDARD_RULES;
const t = (color: string, n: number, copy = 1) => `${color}.${n}.${copy}`;
const J1 = 'J.1';
const J2 = 'J.2';

describe('groups', () => {
  it('accepts 3 or 4 same-number tiles of different colours', () => {
    expect(isValidSet([t('teal', 7), t('coral', 7), t('amber', 7)], R)).toBe(true);
    expect(isValidSet([t('teal', 7), t('coral', 7), t('amber', 7), t('plum', 7)], R)).toBe(true);
  });
  it('rejects repeated colours, mixed numbers, too few or too many tiles', () => {
    expect(isValidSet([t('teal', 7), t('teal', 7, 2), t('amber', 7)], R)).toBe(false);
    expect(isValidSet([t('teal', 7), t('coral', 8), t('amber', 7)], R)).toBe(false);
    expect(isValidSet([t('teal', 7), t('coral', 7)], R)).toBe(false);
    expect(isValidSet([t('teal', 7), t('coral', 7), t('amber', 7), t('plum', 7), J1], R)).toBe(false);
  });
  it('accepts jokers standing in for missing colours', () => {
    const a = analyzeSet([t('teal', 9), J1, t('plum', 9)], R);
    expect(a.valid).toBe(true);
    expect(a.kind).toBe('group');
    expect(a.points).toBe(27);
    expect(isValidSet([t('teal', 9), J1, J2], R)).toBe(true);
    expect(isValidSet([t('teal', 9), t('coral', 9), t('amber', 9), J1, J2], R)).toBe(false);
  });
});

describe('runs', () => {
  it('accepts consecutive same-colour tiles in any given order', () => {
    const a = analyzeSet([t('teal', 5), t('teal', 3), t('teal', 4)], R);
    expect(a.valid).toBe(true);
    expect(a.kind).toBe('run');
    expect(a.ordered).toEqual([t('teal', 3), t('teal', 4), t('teal', 5)]);
    expect(isValidSet([t('amber', 1), t('amber', 2), t('amber', 3)], R)).toBe(true);
    expect(isValidSet(Array.from({ length: 13 }, (_, i) => t('plum', i + 1)), R)).toBe(true);
  });
  it('rejects gaps, mixed colours, duplicates and wrap-around', () => {
    expect(isValidSet([t('teal', 3), t('teal', 4), t('teal', 6)], R)).toBe(false);
    expect(isValidSet([t('teal', 3), t('coral', 4), t('teal', 5)], R)).toBe(false);
    expect(isValidSet([t('teal', 3), t('teal', 4), t('teal', 4, 2), t('teal', 5)], R)).toBe(false);
    expect(isValidSet([t('teal', 12), t('teal', 13), t('teal', 1)], R)).toBe(false);
    expect(isValidSet([t('teal', 13), t('teal', 1), t('teal', 2)], R)).toBe(false);
  });
  it('fills gaps with jokers and extends upward with spare jokers', () => {
    const gap = analyzeSet([t('coral', 4), J1, t('coral', 6)], R);
    expect(gap.valid).toBe(true);
    expect(gap.values).toEqual([4, 5, 6]);
    expect(gap.ordered).toEqual([t('coral', 4), J1, t('coral', 6)]);
    const ext = analyzeSet([t('coral', 10), t('coral', 11), J1], R);
    expect(ext.values).toEqual([10, 11, 12]);
    expect(ext.points).toBe(33);
    const top = analyzeSet([t('coral', 12), t('coral', 13), J1], R); // cannot go to 14: joker is 11
    expect(top.valid).toBe(true);
    expect(top.values).toEqual([11, 12, 13]);
  });
  it('rejects runs whose jokers cannot fit between 1 and 13', () => {
    expect(isValidSet([t('teal', 3), J1, t('teal', 7)], R)).toBe(false); // two holes, one joker
    const fullSpan = [...Array.from({ length: 12 }, (_, i) => t('teal', i + 1)), J1, J2];
    expect(isValidSet(fullSpan, R)).toBe(false); // 14 tiles
  });
  it('rejects a set made only of jokers', () => {
    expect(isValidSet([J1, J2, 'J.3'], R)).toBe(false);
  });
});
