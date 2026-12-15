import { describe, expect, it } from 'vitest';
import { type GameState, type TileId, STANDARD_RULES, arrangeTable, botActions, createGame, hintPlan, hintState, planHint, planSteps, reducer } from '../../engine/index.ts';
import { type Lang, type T, translate } from '../i18n.ts';
import { batchim, finalText, josa, setName, stepText, techniqueName, tilesName } from '../hintWords.ts';

const tc = (color: string, n: number, copy = 1) => `${color}.${n}.${copy}`;
const T = (lang: Lang): T => (key, params) => translate(lang, key, params);
const rules = STANDARD_RULES;

function setup(rack: TileId[], table: TileId[][], melded = true): GameState {
  const g = createGame({ seed: 1, firstSeat: 0, players: [{ name: 'P1', isBot: false }, { name: 'P2', isBot: true }] });
  const players = g.players.map((p, i) => ({ ...p, rack: i === 0 ? rack : [tc('amber', 2, 2)], hasMelded: i === 0 ? melded : true }));
  const l = arrangeTable(table, { table: [], pos: [] });
  return { ...g, players, table: l.table, tablePos: l.pos, working: { table: l.table.map((s) => [...s]), rack: [...rack], pos: l.pos.map((p) => ({ ...p })) } };
}
const say = (lang: Lang, rack: TileId[], table: TileId[][], target: TileId[][]) =>
  planSteps(setup(rack, table), target).map((s) => {
    const w = stepText(s, T(lang), rules, lang);
    return [techniqueName(s, T(lang), rules), w.text, w.result, w.leaves].filter(Boolean).join(' | ');
  });

describe('hint wording', () => {
  it('Korean particles follow the last sound, numbers included', () => {
    expect(josa('청록 4', '을')).toBe('를'); // 사
    expect(josa('청록 7', '을')).toBe('을'); // 칠
    expect(josa('청록 10', '이')).toBe('이'); // 십
    expect(josa('조커', '을')).toBe('를');
    expect(josa('산호 4-5-6 런', '이')).toBe('이');
    expect(josa('9 세 장 그룹', '으로')).toBe('으로');
    expect(josa('청록 1', '으로')).toBe('로'); // 일: ㄹ takes 로
    expect(batchim('abc')).toBeNull();
  });

  it('names tiles and sets as a person would, with the game colour names', () => {
    expect(tilesName([tc('teal', 6), tc('teal', 7)], T('en'), rules, 'en')).toBe('teal 6-7');
    expect(setName([tc('coral', 4), 'J.1', tc('coral', 6)], T('en'), rules, 'en')).toBe('the coral 4-joker-6 run');
    expect(setName(['coral', 'teal', 'amber'].map((c) => tc(c, 9)), T('en'), rules, 'en')).toBe('the three 9s');
    expect(setName(['coral', 'teal', 'amber', 'plum'].map((c) => tc(c, 9)), T('ko'), rules, 'ko')).toBe('9 네 장 그룹');
    expect(setName([tc('coral', 4), 'J.1', tc('coral', 6)], T('ko'), rules, 'ko')).toBe('산호 4-조커-6 런');
  });

  it('extend, split-and-rebuild and joker swap read step by step in English', () => {
    expect(say('en', [tc('coral', 7)], [[4, 5, 6].map((n) => tc('coral', n))], [[4, 5, 6, 7].map((n) => tc('coral', n))])).toEqual([
      'Extend a run | Take your coral 7 from the rack and add it to the coral 4-5-6 run. | That makes the coral 4-5-6-7 run.',
    ]);
    const run = [3, 4, 5, 6, 7].map((n) => tc('teal', n));
    expect(say('en', [tc('teal', 8)], [run], [run.slice(0, 3), [6, 7, 8].map((n) => tc('teal', n))])).toEqual([
      'Split a run | Split the teal 3-4-5-6-7 run after the 5: move the teal 6-7 to an empty spot. | So far: the teal 6-7. A later step finishes this set. | Left behind: the teal 3-4-5 run.',
      'Extend a run | Take your teal 8 from the rack and add it to the teal 6-7. | That makes the teal 6-7-8 run.',
    ]);
    expect(say('en', [tc('coral', 5), tc('teal', 9), tc('teal', 10)], [[tc('coral', 4), 'J.1', tc('coral', 6)]], [[4, 5, 6].map((n) => tc('coral', n)), [tc('teal', 9), tc('teal', 10), 'J.1']])).toEqual([
      'Free a joker by replacing it | Take your coral 5 from the rack and add it to the coral 4-joker-6 run. The joker there is now free to use somewhere else. | That makes the coral 4-5-6-joker run.',
      'New set | Take your teal 9-10 from the rack and lay them down in an empty spot on the table. | So far: the teal 9-10. A later step finishes this set.',
      'Move a joker | Take the joker out of the coral 4-5-6-joker run and add it to the teal 9-10. | That makes the teal 9-10-joker run.',
    ]);
  });

  it('the same steps in Korean (합니다체)', () => {
    expect(say('ko', [tc('coral', 7)], [[4, 5, 6].map((n) => tc('coral', n))], [[4, 5, 6, 7].map((n) => tc('coral', n))])).toEqual([
      '런 늘리기 | 랙에서 내 산호 7을 꺼내 산호 4-5-6 런에 이어 붙입니다. | 이제 산호 4-5-6-7 런이 됩니다.',
    ]);
    const run = [3, 4, 5, 6, 7].map((n) => tc('teal', n));
    expect(say('ko', [tc('teal', 8)], [run], [run.slice(0, 3), [6, 7, 8].map((n) => tc('teal', n))])).toEqual([
      '런 나누기 | 청록 3-4-5-6-7 런을 5 뒤에서 나눕니다. 청록 6-7을 빈 곳으로 옮깁니다. | 지금은 청록 6-7입니다. 이 세트는 다음 단계에서 마저 완성합니다. | 남는 세트: 청록 3-4-5 런.',
      '런 늘리기 | 랙에서 내 청록 8을 꺼내 청록 6-7에 이어 붙입니다. | 이제 청록 6-7-8 런이 됩니다.',
    ]);
    expect(say('ko', [tc('coral', 5), tc('teal', 9), tc('teal', 10)], [[tc('coral', 4), 'J.1', tc('coral', 6)]], [[4, 5, 6].map((n) => tc('coral', n)), [tc('teal', 9), tc('teal', 10), 'J.1']])).toEqual([
      '조커 대신 넣어 빼내기 | 랙에서 내 산호 5를 꺼내 산호 4-조커-6 런에 붙입니다. 이제 거기 있던 조커를 다른 곳에 쓸 수 있습니다. | 이제 산호 4-5-6-조커 런이 됩니다.',
      '새 세트 | 랙에서 내 청록 9-10을 꺼내 테이블 빈 곳에 놓습니다. | 지금은 청록 9-10입니다. 이 세트는 다음 단계에서 마저 완성합니다.',
      '조커 옮기기 | 산호 4-5-6-조커 런에서 조커를 빼서 청록 9-10에 붙입니다. | 이제 청록 9-10-조커 런이 됩니다.',
    ]);
  });

  it('the last line gives the opening-meld points before the meld', () => {
    const s = setup([tc('teal', 10), tc('teal', 11), tc('teal', 12), tc('coral', 1)], [], false);
    const plan = hintPlan(hintState(s, 0), planHint(s));
    if (plan.kind !== 'play') throw new Error('expected a play');
    expect(finalText(plan, T('en'), rules, 'en')).toBe('When every step is done you have played the teal 10-11-12 run: 33 points toward the 30 you need to open. Then press End turn.');
    expect(finalText(plan, T('ko'), rules, 'ko')).toBe('모든 단계를 마치면 청록 10-11-12 런을 낸 것입니다. 첫 등록에 필요한 30점 중 33점입니다. 그다음 턴 끝내기를 누릅니다.');
  });

  it('every step of many seeded hints has full sentences in both languages (no missing key or placeholder)', () => {
    let n = 0;
    for (let seed = 1; seed <= 12; seed++) {
      let s = createGame({ seed: `words-${seed}`, players: [{ name: 'a', isBot: true, level: 'hard' }, { name: 'b', isBot: true, level: 'hard' }] });
      for (let turn = 0; turn < 50 && s.phase === 'playing'; turn++) {
        const plan = hintPlan(hintState(s, s.current), planHint(s, s.current, 30));
        if (plan.kind === 'play') {
          for (const lang of ['en', 'ko'] as const) {
            const lines = [finalText(plan, T(lang), rules, lang), ...plan.steps.flatMap((x) => Object.values(stepText(x, T(lang), rules, lang)).concat(techniqueName(x, T(lang), rules)))].filter((x): x is string => !!x);
            for (const line of lines) {
              expect(line, line).not.toMatch(/[{}]|hint\.|undefined|J\.\d|\.\d\.\d/);
              if (lang === 'ko') expect(line, line).toMatch(/[가-힣]/);
            }
            n += lines.length;
          }
        }
        s = botActions(s).reduce(reducer, s);
      }
    }
    expect(n).toBeGreaterThan(300);
  });
});
