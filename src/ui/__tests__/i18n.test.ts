import { describe, expect, it } from 'vitest';
import { REACTIONS, type ErrorCode } from '../../net/protocol.ts';
import { translate } from '../i18n.ts';
import { en } from '../i18n/en.ts';
import { ko } from '../i18n/ko.ts';

/* Every English string has a Korean one, with the same placeholders; every code the engine/server can send has text. */

// `{tiles_을}` is `{tiles}` with its Korean particle attached (hintWords.withParticles): the same placeholder.
const placeholders = (s: string) => [...new Set([...s.matchAll(/\{([^{}\s]+)\}/g)].map((m) => m[1].replace(/_(을|이|은|과|으로|이에요)$/, '')))].sort();

describe('i18n', () => {
  it('Korean has every key, and nothing extra', () => {
    const missing = Object.keys(en).filter((k) => !(k in ko));
    const extra = Object.keys(ko).filter((k) => !(k in en));
    expect(missing).toEqual([]);
    expect(extra).toEqual([]);
  });

  it('Korean strings are filled in, different from English where it matters, and keep the placeholders', () => {
    for (const [k, v] of Object.entries(en)) {
      const kv = (ko as Record<string, string>)[k];
      expect(kv, k).toBeTruthy();
      expect(placeholders(kv), k).toEqual(placeholders(v));
    }
    // Real translations, not copies: at least 95% of the strings contain Hangul.
    const hangul = Object.values(ko).filter((v) => /[가-힣]/.test(v)).length;
    expect(hangul / Object.keys(ko).length).toBeGreaterThan(0.95);
  });

  it('covers every code the engine and server produce', () => {
    const setCodes = ['too-few', 'only-jokers', 'group-too-big', 'group-number', 'group-color', 'run-color', 'run-repeat', 'run-gap', 'run-range', 'run-too-long'];
    const turnCodes = ['layout', 'tiles-mismatch', 'table-to-rack', 'invalid-set', 'no-rack-tile', 'touch-before-meld', 'meld-under'];
    const moveCodes = ['tile-unavailable', 'meld-first-move', 'meld-first-add', 'off-table', 'no-set', 'no-room', 'not-your-tiles'];
    const logKinds = ['play', 'meld', 'draw', 'pass', 'timeout', 'out', 'blocked'];
    const errCodes: ErrorCode[] = ['no-room', 'full', 'started', 'replaced', 'removed', 'turn', 'illegal', 'host', 'bad', 'need-players', 'not-over', 'connected', 'bot-seat', 'no-game', 'pin', 'rate-pin', 'rate-create', 'rate-react', 'no-hints', 'watching', 'watch-full', 'watch-off', 'emotes-off', 'no-seat'];
    const keys = [...setCodes.map((c) => `set.${c}`), ...turnCodes.map((c) => `turn.${c}`), ...moveCodes.map((c) => `move.${c}`), ...logKinds.map((c) => `log.${c}`), ...errCodes.map((c) => `err.${c}`), ...REACTIONS.map((c) => `react.${c}`)];
    for (const k of keys) {
      expect(k in en, k).toBe(true);
      expect(k in ko, k).toBe(true);
    }
  });

  it("the viewer's own moves and win read in the second person, without 님 on 나", () => {
    expect(translate('en', 'log.you.out', {})).toBe('You emptied your rack!');
    expect(translate('en', 'log.you.play', { tiles: 1, count: 1 })).toBe('You played 1 tile');
    expect(translate('en', 'results.outYou', {})).toBe('You emptied your rack.');
    expect(translate('ko', 'log.you.play', { tiles: 4, count: 4 })).toBe('내가 4장을 냄');
    expect(translate('ko', 'results.outYou', {})).toBe('랙을 모두 비웠어요.');
    // Every log line with a name has a viewer variant, and none of them names or honours the viewer.
    for (const k of Object.keys(en).filter((k) => /^log\.(meld|play|draw|pass|timeout|out)(_one)?$/.test(k))) {
      const you = k.replace('log.', 'log.you.');
      expect(you in en, you).toBe(true);
      expect((en as Record<string, string>)[you]).not.toMatch(/\{name\}|their/);
      expect((ko as Record<string, string>)[you]).not.toMatch(/\{name\}|님/);
    }
  });

  it('Korean hints use 해요체 like the rest of the game, and the last step says "End turn" once', () => {
    const hints = Object.entries(ko).filter(([k]) => k.startsWith('hint.'));
    expect(hints.filter(([, v]) => /니다|십시오|셨/.test(v))).toEqual([]);
    for (const lang of ['en', 'ko'] as const) {
      const done = `${translate(lang, 'hint.done')} ${translate(lang, 'hint.final', { sets: 'X', sets_이: 'X가' })}`;
      expect(done.match(/End turn|턴 끝내기/g), done).toHaveLength(1);
    }
  });

  it('fills placeholders and picks the _one form', () => {
    expect(translate('en', 'log.play', { name: 'Ada', tiles: 3, count: 3 })).toBe('Ada played 3 tiles');
    expect(translate('en', 'log.play', { name: 'Ada', tiles: 1, count: 1 })).toBe('Ada played 1 tile');
    expect(translate('ko', 'log.play', { name: 'Ada', tiles: 3, count: 3 })).toBe('Ada 님이 3장을 냄');
    expect(translate('ko', 'turn.meld-under', { need: 30, have: 21 })).toBe('첫 등록은 30점 이상이어야 해요 (지금 21점)');
    expect(translate('en', 'no.such.key')).toBe('no.such.key');
  });
});
