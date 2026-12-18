// The lines of what the editor would save, built block by block and kept
// per block, so an edit only re-reads the block it touched.
import { describe, it, expect } from 'vitest';
import { EditorState, TextSelection } from 'prosemirror-state';
import { parseMarkdownToDoc } from '../../../src/lib/editor/parser';
import { serializeDocToMarkdown } from '../../../src/lib/editor/serializer';
import { matchText, serializerLineMap, lineMapWork } from '../../../src/lib/editor/line-map';
import { corpus, bigList } from './corpus';

describe('serializerLineMap', () => {
  it('equals matching the whole saved text', () => {
    for (const [name, md] of corpus()) {
      const doc = parseMarkdownToDoc(md);
      expect(serializerLineMap(doc), name).toEqual(matchText(doc, serializeDocToMarkdown(doc)));
    }
  });

  it('re-reads only the edited block', () => {
    const md = Array.from({ length: 200 }, (_, i) => `Paragraph number ${i} here.`).join('\n\n') + '\n';
    const state = EditorState.create({ doc: parseMarkdownToDoc(md) });
    const before = serializerLineMap(state.doc);
    // Inside paragraph 100.
    const target = before.find((e) => e.line === 199)!;
    const tr = state.tr.setSelection(TextSelection.create(state.doc, target.pos + 3)).insertText('xyz');
    lineMapWork.blocksMatched = 0;
    const after = serializerLineMap(tr.doc);
    expect(lineMapWork.blocksMatched).toBe(1);
    expect(after.map((e) => e.line)).toEqual(before.map((e) => e.line));
    const k = before.indexOf(target);
    expect(after[k + 1].pos).toBe(before[k + 1].pos + 3);
    expect(after[k - 1].pos).toBe(before[k - 1].pos);
  });

  it('rebuilds a 400 KB single list after an edit quickly', () => {
    const state = EditorState.create({ doc: parseMarkdownToDoc(bigList(4500)) });
    serializerLineMap(state.doc);
    const tr = state.tr.insertText('q', 5);
    serializeDocToMarkdown(tr.doc); // the save would render the block anyway
    const t = performance.now();
    const map = serializerLineMap(tr.doc);
    expect(performance.now() - t).toBeLessThan(150);
    expect(map.length).toBeGreaterThan(4500);
  });
});
