import { describe, it, expect } from 'vitest';
import { render } from '../../src/lib/MarkdownRenderer';
import { parseSrc, elementsForLines, linesOf, linesOfRange, formatSpot } from '../../src/lib/source-lines';

async function article(markdown: string): Promise<HTMLElement> {
  const el = document.createElement('article');
  el.innerHTML = (await render(markdown)).html;
  document.body.replaceChildren(el);
  return el;
}

const src = (el: Element | null | undefined) => el?.getAttribute('data-src');

describe('the reader marks where each block came from', () => {
  it('stamps headings, paragraphs, lists, items, quotes, tables, rows and rules', async () => {
    const root = await article(
      ['# Title', '', 'One', 'two', '', '- a', '- b', '', '> quote', '', '| h |', '| - |', '| c |', '', '---'].join('\n'),
    );
    expect(src(root.querySelector('h1'))).toBe('1-1');
    expect(src(root.querySelector('p'))).toBe('3-4');
    expect(src(root.querySelector('ul'))).toBe('6-7');
    expect([...root.querySelectorAll('li')].map(src)).toEqual(['6-6', '7-7']);
    expect(src(root.querySelector('blockquote'))).toBe('9-9');
    expect(src(root.querySelector('table'))).toBe('11-13');
    expect(src(root.querySelector('tbody tr'))).toBe('13-13');
    expect(src(root.querySelector('hr'))).toBe('15-15');
  });

  it('counts front matter, so numbers are the file’s own lines', async () => {
    const root = await article(['---', 'title: x', '---', '', 'Body'].join('\n'));
    expect(src(root.querySelector('details.front-matter'))).toBe('1-3');
    expect(src(root.querySelector('p'))).toBe('5-5');
  });

  it('stamps code (through the highlighter), diagrams and callouts', async () => {
    const root = await article(
      ['```ts', 'const a = 1;', '```', '', '```mermaid', 'graph TD; A-->B', '```', '', '> [!note]', '> hi'].join('\n'),
    );
    expect(src(root.querySelector('pre'))).toBe('1-3');
    expect(root.querySelector('pre')?.classList.contains('shiki')).toBe(true);
    expect(src(root.querySelector('.mermaid-block'))).toBe('5-7');
    expect(src(root.querySelector('.callout'))).toBe('9-10');
  });
});

describe('parseSrc', () => {
  it('reads a stamp', () => {
    const el = document.createElement('p');
    el.setAttribute('data-src', '4-9');
    expect(parseSrc(el)).toEqual([4, 9]);
  });
  it('ignores anything that is not a stamp', () => {
    const el = document.createElement('p');
    for (const v of ['', '4', 'a-b', '9-4', '0-2', '4-9 ']) {
      el.setAttribute('data-src', v);
      expect(parseSrc(el)).toBeNull();
    }
  });
});

describe('elementsForLines', () => {
  const doc = ['# Title', '', 'Para one', '', '- a', '- b', '- c', '', 'Para two'].join('\n');

  it('finds the innermost block holding a line', async () => {
    const root = await article(doc);
    expect(elementsForLines(root, 6, 6).map((e) => e.textContent)).toEqual(['b']);
    expect(elementsForLines(root, 3, 3).map((e) => e.tagName)).toEqual(['P']);
  });

  it('a range gives every outermost block it touches', async () => {
    const root = await article(doc);
    expect(elementsForLines(root, 3, 6).map((e) => e.tagName)).toEqual(['P', 'UL']);
  });

  it('a blank line lands on the block before it', async () => {
    const root = await article(doc);
    expect(elementsForLines(root, 4, 4).map((e) => e.textContent)).toEqual(['Para one']);
  });

  it('a line past the end lands on the last block', async () => {
    const root = await article(doc);
    expect(elementsForLines(root, 500, 600).map((e) => e.textContent)).toEqual(['Para two']);
  });

  it('nothing for a page with no stamps', () => {
    const root = document.createElement('article');
    root.innerHTML = '<p>x</p>';
    expect(elementsForLines(root, 1, 1)).toEqual([]);
  });
});

describe('linesOf / linesOfRange / formatSpot', () => {
  it('the lines of whatever was clicked', async () => {
    const root = await article('Para\n\n- **bold** item\n');
    const strong = root.querySelector('strong')!;
    expect(linesOf(strong, root)).toEqual([3, 3]);
    expect(linesOf(root, root)).toBeNull();
  });

  it('a selection spans the lines of both its ends', async () => {
    const root = await article('First\n\nSecond\n\nThird');
    const ps = root.querySelectorAll('p');
    const range = document.createRange();
    range.setStart(ps[0].firstChild!, 1);
    range.setEnd(ps[2].firstChild!, 2);
    expect(linesOfRange(range, root)).toEqual([1, 5]);
  });

  it('writes path:line or path:start-end', () => {
    expect(formatSpot('C:\\n\\a.md', [4, 4])).toBe('C:\\n\\a.md:4');
    expect(formatSpot('/n/a.md', [4, 9])).toBe('/n/a.md:4-9');
  });
});

describe('elementsForLines: fallbacks follow the file, not the page', () => {
  it('a blank line lands on the block above it, not on a footnote drawn at the bottom', async () => {
    const root = await article(['# Title', '', 'See this[^1].', '', '[^1]: The note.', '', 'Para A', '', '', '', 'Para B'].join('\n'));
    expect(elementsForLines(root, 9, 9).map((e) => e.textContent)).toEqual(['Para A']);
  });

  // 2000 blocks: the property is what matters (a quadratic regression would
  // multiply the lookups whatever their number), and rendering is the slow
  // part of this file when 225 others run beside it (hence the timeout).
  it('a huge range on a long page stays linear', async () => {
    // The property is linear work, not a time: the page is walked once, not
    // once per block. Counted as DOM lookups, which is what a quadratic
    // regression would multiply - a clock would only say how busy the
    // machine is.
    const root = await article(Array.from({ length: 2000 }, (_, i) => `Para ${i}`).join('\n\n'));
    const spy = vi.spyOn(Element.prototype, 'querySelectorAll');
    try {
      expect(elementsForLines(root, 1, 9_999_999)).toHaveLength(2000);
    } finally {
      // A handful for the blocks and the constant fallback probes.
      expect(spy.mock.calls.length).toBeLessThan(50);
      spy.mockRestore();
    }
  }, 60_000);
});
