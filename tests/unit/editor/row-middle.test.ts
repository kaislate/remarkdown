// Where a line number sits beside its row. jsdom has no layout, so the
// rectangles are stubbed: every block is laid out from given boxes.
import { describe, it, expect, afterEach, vi } from 'vitest';
import type { EditorView } from 'prosemirror-view';
import { createEditorView } from '../../../src/lib/editor/view';
import { rowMiddle } from '../../../src/lib/editor/row-middle';

let view: EditorView | null = null;
afterEach(() => {
  view?.destroy();
  view = null;
  vi.restoreAllMocks();
});

function rect(top: number, height: number): DOMRect {
  return { top, bottom: top + height, height, left: 0, right: 100, width: 100, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
}

function setup(md: string, boxes: (el: Element) => DOMRect | null) {
  const parent = document.createElement('div');
  document.body.append(parent);
  view = createEditorView(parent, md, () => {});
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return boxes(this) ?? rect(0, 0);
  });
  return view;
}

// The position just before the first top-level block of `type`.
function blockPos(v: EditorView, type: string): number {
  let at = -1;
  v.state.doc.forEach((n, offset) => {
    if (at < 0 && n.type.name === type) at = offset;
  });
  return at;
}

describe('rowMiddle', () => {
  it('a code fence sits in the space above the first line of code', () => {
    const v = setup('```js\nlet a = 1;\n```\n', (el) => (el.tagName === 'PRE' ? rect(100, 80) : null));
    const pos = blockPos(v, 'code_block');
    vi.spyOn(v, 'coordsAtPos').mockImplementation((p) => (p === pos + 1 ? { top: 114, bottom: 136, left: 0, right: 0 } : { top: 0, bottom: 0, left: 0, right: 0 }));
    expect(rowMiddle(v, pos)).toBe(107);
  });

  it("a callout's [!type] line is its header row", () => {
    const v = setup('> [!note] Hi\n> body\n', (el) =>
      el.classList.contains('callout-header') ? rect(200, 30) : el.classList.contains('callout') ? rect(190, 90) : null,
    );
    expect(rowMiddle(v, blockPos(v, 'callout'))).toBe(215);
  });

  it('a one-row formula: its middle; a tall one: beside its first line', () => {
    const v = setup('$$\nx\n$$\n', (el) => (el.closest('.ProseMirror') && el.parentElement?.classList.contains('ProseMirror') ? rect(300, 40) : null));
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ lineHeight: '24px' } as CSSStyleDeclaration);
    const pos = blockPos(v, 'math_block');
    expect(rowMiddle(v, pos)).toBe(320);
    vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
      return this.parentElement?.classList.contains('ProseMirror') ? rect(300, 200) : rect(0, 0);
    });
    expect(rowMiddle(v, pos)).toBe(312);
  });

  it('inside text: the middle of the caret row', () => {
    const v = setup('hello\n', () => null);
    vi.spyOn(v, 'coordsAtPos').mockReturnValue({ top: 50, bottom: 70, left: 0, right: 0 });
    expect(rowMiddle(v, 1)).toBe(60);
  });
});
