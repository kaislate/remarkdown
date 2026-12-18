// The editor's line-number column logic, on a real editor view: which
// numbers show, from the caret, and how they follow edits.
import { describe, it, expect, afterEach } from 'vitest';
import { TextSelection } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { createEditorView } from '../../../src/lib/editor/view';
import { createLineColumn, caretLineAt, type LineColumn } from '../../../src/lib/editor/line-column';
import type { ShownLine } from '../../../src/lib/line-numbers-layout';

let view: EditorView | null = null;
let column: LineColumn | null = null;
afterEach(() => {
  column?.destroy();
  view?.destroy();
  view = column = null;
});

// Every row measured 24px below the one before (in document order).
function setup(md: string, opts: { disk?: string | null; mode?: 'cursor' | 'always' } = {}) {
  const parent = document.createElement('div');
  document.body.append(parent);
  let shown: ShownLine[] = [];
  const v = createEditorView(parent, md, () => {}, undefined, undefined, (tr) => column?.transaction(tr));
  view = v;
  column = createLineColumn({
    view: v,
    diskText: opts.disk === undefined ? md : opts.disk,
    mode: () => opts.mode ?? 'cursor',
    rowY: (pos) => pos * 24,
    band: () => ({ top: 0, bottom: 1e9 }),
    onLines: (l) => { shown = l; },
    frame: (fn) => fn(),
    schedule: (run) => { run(); return () => {}; },
  });
  column.refresh();
  return { v, lines: () => shown };
}

function caretInto(v: EditorView, text: string) {
  let at = -1;
  v.state.doc.descendants((n, pos) => {
    if (at < 0 && n.isText && n.text!.includes(text)) at = pos + n.text!.indexOf(text);
  });
  v.dispatch(v.state.tr.setSelection(TextSelection.create(v.state.doc, at)));
}

const current = (l: ShownLine[]) => l.find((s) => s.current)?.line;

describe('caretLineAt', () => {
  it('is the line of the last entry at or before the caret', () => {
    const map = [{ line: 1, pos: 1 }, { line: 3, pos: 10 }, { line: 7, pos: 20 }];
    expect(caretLineAt(map, 0)).toBe(1);
    expect(caretLineAt(map, 15)).toBe(3);
    expect(caretLineAt(map, 99)).toBe(7);
    expect(caretLineAt([], 5)).toBeNull();
  });
});

describe('createLineColumn', () => {
  const md = Array.from({ length: 30 }, (_, i) => `Paragraph ${i + 1}`).join('\n\n') + '\n';

  it('around the cursor shows the caret line and ten either side', () => {
    const { v, lines } = setup(md);
    caretInto(v, 'Paragraph 15');
    expect(current(lines())).toBe(29);
    expect(Math.min(...lines().map((l) => l.line))).toBeGreaterThanOrEqual(19);
    expect(Math.max(...lines().map((l) => l.line))).toBeLessThanOrEqual(39);
  });

  it('follows the caret', () => {
    const { v, lines } = setup(md);
    caretInto(v, 'Paragraph 3');
    expect(current(lines())).toBe(5);
    caretInto(v, 'Paragraph 4');
    expect(current(lines())).toBe(7);
  });

  it('always shows every line', () => {
    const { lines } = setup(md, { mode: 'always' });
    expect(lines()).toHaveLength(30);
  });

  it('disk lines before the first edit, saved lines after', () => {
    const disk = 'A\nwrapped\n\nB\n';
    const { v, lines } = setup(disk, { mode: 'always' });
    expect(lines().map((l) => l.line)).toEqual([1, 4]);
    v.dispatch(v.state.tr.insertText('x', 2));
    expect(lines().map((l) => l.line)).toEqual([1, 3]);
  });
});
