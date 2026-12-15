import { isValidElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { translate } from '../i18n.ts';
import { initial, isolate, nameText } from '../Name.tsx';

/* Player names in any script: isolated wherever they are shown, and a visible letter on the avatar. */

describe('player names', () => {
  it('the avatar shows the first visible character, never a direction mark or a space', () => {
    expect(initial('ada')).toBe('A');
    expect(initial('\u202eabc 민수')).toBe('A');
    expect(initial('\u200b 민수')).toBe('민');
    expect(initial('😀 Jo')).toBe('😀');
    expect(initial('محمد')).toBe('م');
    expect(initial('\u2066\u2069')).toBe('?');
  });

  it('a sentence keeps its words as text and puts the name in its own <bdi>', () => {
    const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) => translate('en', key, params);
    const node = nameText(t, 'log.draw', { name: 'זאב' });
    expect(isValidElement(node)).toBe(true);
    expect(renderToStaticMarkup(node as never)).toBe('<bdi>זאב</bdi> drew a tile');
    const ko = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) => translate('ko', key, params);
    expect(renderToStaticMarkup(nameText(ko, 'results.wins', { name: 'محمد علي' }) as never)).toBe('<bdi>محمد علي</bdi> 님이 이번 라운드 승리');
    expect(isolate('abc')).toBe('\u2068abc\u2069');
    // The viewer's own line has no name in it, and none is added.
    expect(nameText(ko, 'log.you.draw', { name: '나' })).toBe('내가 한 장 뽑음');
  });
});
