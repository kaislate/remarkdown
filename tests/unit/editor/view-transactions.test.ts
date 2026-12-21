// onTransaction sees every transaction that changed the editor, including
// the ones plugins append (prosemirror-tables' fixTables), so whoever
// follows the document's positions (the line-number column) stays in step.
import { describe, it, expect } from 'vitest';
import { EditorState, Plugin, type Transaction } from 'prosemirror-state';
import { createEditorView } from '../../../src/lib/editor/view';
import { parseMarkdownToDoc } from '../../../src/lib/editor/parser';

describe('createEditorView onTransaction', () => {
  it('is called for appended transactions too', () => {
    // Appends one insertion after the first change.
    let appended = false;
    const appender = new Plugin({
      appendTransaction: (_trs, _old, state) => {
        if (appended) return null;
        appended = true;
        return state.tr.insertText('!', 1);
      },
    });
    const restored = EditorState.create({ doc: parseMarkdownToDoc('hello\n'), plugins: [appender] });
    const seen: Transaction[] = [];
    const parent = document.createElement('div');
    const view = createEditorView(parent, '', () => {}, restored, undefined, (tr) => seen.push(tr));
    view.dispatch(view.state.tr.insertText('x', 1));
    expect(seen).toHaveLength(2);
    expect(seen[1].docChanged).toBe(true);
    expect(seen[1].doc).toBe(view.state.doc);
    expect(view.state.doc.textContent).toBe('!xhello');
    view.destroy();
  });
});
