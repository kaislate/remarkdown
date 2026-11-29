import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { get } from 'svelte/store';
import { render } from '../../src/lib/MarkdownRenderer';
import { parseLines, findPlace, findFragment, washBlocks, goToPlace, applyPendingPlace, WASH_MS } from '../../src/lib/place';
import { createSession } from '../../src/stores/sessions';
import { toasts, clearToasts } from '../../src/stores/toasts';

async function article(markdown: string): Promise<HTMLElement> {
  const el = document.createElement('article');
  el.innerHTML = (await render(markdown)).html;
  document.body.replaceChildren(el);
  return el;
}

const DOC = ['# Title', '', 'Para one', '', '- a', '- b', '', 'Para two'].join('\n');

describe('parseLines', () => {
  it('reads a line or a range, however it is written', () => {
    expect(parseLines('133')).toEqual({ start: 133, end: 133 });
    expect(parseLines(' 133-140 ')).toEqual({ start: 133, end: 140 });
    expect(parseLines('133–140')).toEqual({ start: 133, end: 140 });
    expect(parseLines('L133')).toEqual({ start: 133, end: 133 });
    expect(parseLines('l133-L140')).toEqual({ start: 133, end: 140 });
    expect(parseLines('140-133')).toEqual({ start: 133, end: 140 });
    expect(parseLines('133:7')).toEqual({ start: 133, end: 133 });
  });

  it('is not a line otherwise', () => {
    for (const t of ['', 'abc', '0', '12345678', '1-', 'Setup', '3.5', '-4']) expect(parseLines(t)).toBeNull();
  });
});

describe('findPlace / goToPlace', () => {
  it('finds the blocks for lines', async () => {
    const root = await article(DOC);
    expect(findPlace(root, { kind: 'lines', start: 6, end: 6 }).map((e) => e.textContent)).toEqual(['b']);
  });

  it('marks what it lands on, then lets the mark fade', async () => {
    vi.useFakeTimers();
    try {
      const root = await article(DOC);
      expect(goToPlace(root, { kind: 'lines', start: 3, end: 3 })).toBe(true);
      const p = root.querySelector('p')!;
      expect(p.classList.contains('rmd-arrived')).toBe(true);
      vi.advanceTimersByTime(WASH_MS + 1);
      expect(p.classList.contains('rmd-arrived')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a second arrival restarts the mark rather than ending early', () => {
    vi.useFakeTimers();
    try {
      const el = document.createElement('p');
      washBlocks([el]);
      vi.advanceTimersByTime(WASH_MS - 100);
      washBlocks([el]);
      vi.advanceTimersByTime(200);
      expect(el.classList.contains('rmd-arrived')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says so when there is nowhere to go', () => {
    const root = document.createElement('article');
    expect(goToPlace(root, { kind: 'lines', start: 1, end: 1 })).toBe(false);
  });
});

describe('applyPendingPlace', () => {
  beforeEach(() => clearToasts());
  afterEach(() => clearToasts());

  it('goes to the place once, then forgets it', async () => {
    const root = await article(DOC);
    const s = createSession();
    s.pendingPlace = { kind: 'lines', start: 8, end: 8 };
    applyPendingPlace(s, root);
    expect(s.pendingPlace).toBeNull();
    expect(root.querySelector('.rmd-arrived')?.textContent).toBe('Para two');
  });

  it('does not move an editing tab, and says how to get there later', async () => {
    const root = await article(DOC);
    const s = createSession();
    s.editMode.set(true);
    s.pendingPlace = { kind: 'lines', start: 8, end: 8 };
    applyPendingPlace(s, root);
    expect(s.pendingPlace).toBeNull();
    expect(root.querySelector('.rmd-arrived')).toBeNull();
    expect(get(toasts).map((t) => t.message).join(' ')).toMatch(/line 8/);
  });
});

describe('findFragment: the part after # in a link', () => {
  const DOC2 = ['# Setup guide', '', 'Intro[^1]', '', '## Notes', '', 'a', '', '## Notes', '', 'b', '', '## Café & más!', '', '[^1]: foot'].join('\n');

  it('finds a heading by its slug, as GitHub writes them', async () => {
    const root = await article(DOC2);
    expect(findFragment(root, 'setup-guide').map((e) => e.textContent)).toEqual(['Setup guide']);
    expect(findFragment(root, 'Setup-Guide').map((e) => e.textContent)).toEqual(['Setup guide']);
    expect(findFragment(root, 'Setup guide').map((e) => e.textContent)).toEqual(['Setup guide']);
    expect(findFragment(root, 'café--más').map((e) => e.textContent)).toEqual(['Café & más!']);
  });

  it('a repeated heading is name-1, name-2, …', async () => {
    const root = await article(DOC2);
    const [first] = findFragment(root, 'notes');
    const [second] = findFragment(root, 'notes-1');
    expect(first.nextElementSibling?.textContent).toBe('a');
    expect(second.nextElementSibling?.textContent).toBe('b');
  });

  it('finds an id on the page, and a line written L42', async () => {
    const root = await article(DOC2);
    expect(findFragment(root, 'fn1')[0]?.id).toBe('fn1');
    expect(findFragment(root, 'L7').map((e) => e.textContent)).toEqual(['a']);
  });

  it('never finds anything outside the page', async () => {
    const root = await article(DOC2);
    const app = document.createElement('div');
    app.id = 'app-thing';
    document.body.append(app);
    expect(findFragment(root, 'app-thing')).toEqual([]);
  });

  it('nothing for an unknown or oversized fragment', async () => {
    const root = await article(DOC2);
    expect(findFragment(root, 'nope')).toEqual([]);
    expect(findFragment(root, 'setup-guide' + ' '.repeat(300))).toEqual([]);
  });

  it('a link to a heading in this document lands on it', async () => {
    const root = await article(DOC2);
    expect(goToPlace(root, { kind: 'fragment', text: 'notes-1' })).toBe(true);
    expect(root.querySelector('.rmd-arrived')?.nextElementSibling?.textContent).toBe('b');
  });
});

describe('washBlocks on many blocks', () => {
  it('restarts the fade with one layout read, however many blocks', () => {
    const els = Array.from({ length: 500 }, () => document.createElement('p'));
    let reads = 0;
    const proto = HTMLElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, 'offsetWidth')!;
    Object.defineProperty(proto, 'offsetWidth', { configurable: true, get() { reads += 1; return 0; } });
    try {
      washBlocks(els);
    } finally {
      Object.defineProperty(proto, 'offsetWidth', desc);
    }
    expect(reads).toBeLessThanOrEqual(1);
    expect(els.every((e) => e.classList.contains('rmd-arrived'))).toBe(true);
  });
});

describe('applyPendingPlace says whether it moved the page', () => {
  beforeEach(() => clearToasts());

  it('true when it went there; false when it could not (so the tab’s own position comes back)', async () => {
    const root = await article(DOC);
    const s = createSession();
    s.pendingPlace = { kind: 'lines', start: 3, end: 3 };
    expect(applyPendingPlace(s, root)).toBe(true);
    s.pendingPlace = { kind: 'fragment', text: 'no-such-heading' };
    expect(applyPendingPlace(s, root)).toBe(false);
    s.editMode.set(true);
    s.pendingPlace = { kind: 'lines', start: 3, end: 3 };
    expect(applyPendingPlace(s, root)).toBe(false);
    expect(applyPendingPlace(s, root)).toBe(false); // nothing pending
  });
});
