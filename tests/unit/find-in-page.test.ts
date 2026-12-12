import { describe, it, expect } from 'vitest';
import { findRanges, textIndexOf, MAX_MATCHES } from '../../src/lib/find-in-page';

function root(html: string): HTMLElement {
  const el = document.createElement('article');
  el.innerHTML = html;
  document.body.appendChild(el);
  return el;
}

describe('finding text on the page', () => {
  it('indexes the text across elements, in page order', () => {
    const el = root('<p>Hello <b>bold</b> world</p><p>Second</p>');
    expect(textIndexOf(el).text).toBe('Hello bold worldSecond');
  });

  it('finds every match, case-insensitively by default', () => {
    const el = root('<p>Cat cat CAT</p>');
    expect(findRanges(el, 'cat')).toHaveLength(3);
    expect(findRanges(el, 'cat', true)).toHaveLength(1);
  });

  it('matches across element boundaries', () => {
    const el = root('<p>Hel<b>lo</b> there</p>');
    const [range] = findRanges(el, 'hello');
    expect(range.toString()).toBe('Hello');
  });

  it('an empty query finds nothing', () => {
    expect(findRanges(root('<p>x</p>'), '')).toEqual([]);
  });

  it('stops at the cap', () => {
    const el = root(`<p>${'a'.repeat(MAX_MATCHES + 10)}</p>`);
    expect(findRanges(el, 'a')).toHaveLength(MAX_MATCHES);
  });

  it('finds nothing for text that is not there', () => {
    expect(findRanges(root('<p>abc</p>'), 'zzz')).toEqual([]);
  });
});
