// The line matcher: which line of a markdown text each row of the editor
// came from. Unmatched rows get no number; a later row is never pushed off.
import { describe, it, expect } from 'vitest';
import { parseMarkdownToDoc } from '../../../src/lib/editor/parser';
import { matchText, normalizeLine, probeOf, type LineMap } from '../../../src/lib/editor/line-map';

function ordered(map: LineMap): LineMap {
  for (let i = 1; i < map.length; i++) {
    expect(map[i].pos).toBeGreaterThan(map[i - 1].pos);
    expect(map[i].line).toBeGreaterThanOrEqual(map[i - 1].line);
  }
  return map;
}

const lines = (md: string, text = md) => ordered(matchText(parseMarkdownToDoc(md), text)).map((e) => e.line);

describe('matchText', () => {
  it('disk text: setext heading, wrapped paragraph, tight list', () => {
    expect(lines('Title\n=====\n\nA wrapped\nparagraph here.\n\n* a\n* b\n')).toEqual([1, 4, 7, 8]);
  });

  it('hard break starts a new line', () => {
    expect(lines('one\\\ntwo\n')).toEqual([1, 2]);
  });

  it('code block: fence and each line', () => {
    expect(lines('```js\na\nb\n```\n\nafter\n')).toEqual([1, 2, 3, 6]);
  });

  it('table: header and body rows, not the delimiter', () => {
    expect(lines('| h1 | h2 |\n|---|---|\n| x | y |\n')).toEqual([1, 3]);
  });

  it('front matter', () => {
    expect(lines('---\ntitle: T\n---\n\n# T\n')).toEqual([1, 5]);
  });

  it('callout header and body', () => {
    expect(lines('> [!note] Hi\n> body\n')).toEqual([1, 2]);
  });

  it('repeated probes', () => {
    expect(lines('Note one\n\nNote two\n\nNote one\n')).toEqual([1, 3, 5]);
  });

  it('missed probe resyncs', () => {
    expect(lines('alpha\n\nbeta\n\ngamma\n', 'alpha\n\nCHANGED beta\n\ngamma\n')).toEqual([1, 5]);
  });

  it('link and footnote', () => {
    expect(lines('see [docs](http://x.y) now[^1]\n\n[^1]: n\n')[0]).toBe(1);
  });

  it('a code block line points at its first character', () => {
    const md = '```\nfirst\nsecond\n```\n';
    const doc = parseMarkdownToDoc(md);
    const map = matchText(doc, md);
    expect(doc.textBetween(map[2].pos, map[2].pos + 6)).toBe('second');
  });

  it('CRLF text matches like LF', () => {
    expect(lines('a\n\nb\n', 'a\r\n\r\nb\r\n')).toEqual([1, 3]);
  });

  it("a wrapped paragraph's later lines are never taken for the next row", () => {
    const md = [
      'Installing the tool takes a minute or two, and once it is done',
      'the rest of the setup follows.',
      '',
      'The rest of the setup follows a simple pattern.',
      '',
      '- First item that wraps onto a second line because it is long and',
      '  it keeps going',
      '- It keeps going until the end',
      '',
    ].join('\n');
    expect(lines(md)).toEqual([1, 4, 6, 8]);
  });

  it('rows starting with a formula or a picture are found', () => {
    expect(lines('Where $x$ is fine.\n\nmid\n\nWhere is fine.\n')).toEqual([1, 3, 5]);
    expect(lines('![a cat](cat.png) sits here\n\nnext\n')).toEqual([1, 3]);
  });

  it('a row that is not in the file costs a bounded search', () => {
    const items = Array.from({ length: 4500 }, (_, i) => `- item number ${i} with some words`);
    const md = items.join('\n') + '\n';
    const doc = parseMarkdownToDoc(md);
    const other = items.map((l) => l.replace('item', 'thing')).join('\n') + '\n';
    const t = performance.now();
    expect(matchText(doc, other)).toEqual([]);
    // ~80ms alone; an unbounded scan does ~11x the comparisons. The margin
    // is for a loaded machine running the whole suite in parallel.
    expect(performance.now() - t).toBeLessThan(400);
  });

  it("an indented code block never takes the next fenced block's fence", () => {
    expect(lines('    let x = 1\n\n```\ny\n```\n')).toEqual([1, 3, 4]);
  });

  it('a heading that starts with a number is found', () => {
    expect(lines('intro\n\n### 3. Steps\n\n```\nx\n```\n')).toEqual([1, 3, 5, 6]);
  });

  it('a one-line $$ formula takes one line', () => {
    expect(lines('$$x$$\n\nafter\n')).toEqual([1, 3]);
  });

  it('never throws', () => {
    expect(matchText(parseMarkdownToDoc('# x\n'), '')).toEqual([]);
  });
});

describe('normalizeLine / probeOf', () => {
  it('drops structure, link targets and footnote marks', () => {
    expect(normalizeLine('> - [ ] **Do** the [thing](http://a.b)[^2]!')).toBe('do the thing');
    expect(normalizeLine('## Heading')).toBe('heading');
    expect(normalizeLine('| a | b |')).toBe('a b');
  });

  it('probe is at most 40 characters on a word boundary', () => {
    const probe = probeOf('word '.repeat(20));
    expect(probe.length).toBeLessThanOrEqual(40);
    expect(probe.endsWith('word')).toBe(true);
  });
});
