// blockLayout says where each top-level block's output starts in the saved
// file, using the same joins serializeDocToMarkdown writes.
import { describe, it, expect } from 'vitest';
import { parseMarkdownToDoc } from '../../../src/lib/editor/parser';
import { blockLayout, serializeDocToMarkdown, serializerWork } from '../../../src/lib/editor/serializer';
import { editorSchema } from '../../../src/lib/editor/schema';
import { corpus } from './corpus';

const p = (text: string) => editorSchema.node('paragraph', null, [editorSchema.text(text)]);
const li = (text: string) => editorSchema.node('list_item', null, [p(text)]);
const ul = (...items: string[]) => editorSchema.node('bullet_list', { tight: true }, items.map(li));

describe('blockLayout', () => {
  it("places every block where its output starts in the saved file", () => {
    for (const [name, md] of corpus()) {
      const doc = parseMarkdownToDoc(md);
      const before = serializerWork.fallbacks;
      const saved = serializeDocToMarkdown(doc);
      const fellBack = serializerWork.fallbacks !== before;
      const layout = blockLayout(doc);
      if (fellBack) {
        expect(layout, name).toBeNull();
        continue;
      }
      expect(layout, name).not.toBeNull();
      const lines = saved.split('\n');
      for (const place of layout!) {
        expect(lines.slice(place.line - 1).join('\n').startsWith(place.out), `${name} block ${place.index}`).toBe(true);
      }
    }
  });

  it('puts a list after a list of the same type three newlines on', () => {
    const doc = editorSchema.node('doc', null, [ul('a', 'b'), ul('c')]);
    const layout = blockLayout(doc)!;
    expect(layout.map((b) => b.line)).toEqual([1, 5]);
    expect(serializeDocToMarkdown(doc).split('\n')[4]).toContain('c');
  });
});
