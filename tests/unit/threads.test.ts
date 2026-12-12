import { describe, it, expect } from 'vitest';
import { threadsOf } from '../../src/lib/threads';
import type { Note } from '../../src/lib/schema';

const note = (id: string, replyTo?: string): Note =>
  ({
    id,
    type: 'note',
    anchor: { text: 'x', prefix: '', suffix: '', blockHint: 'p:1' },
    body: id,
    replyTo,
    createdAt: 't',
    updatedAt: 't',
  }) as Note;

describe('threadsOf', () => {
  it('groups replies under their parent, in document order', () => {
    const threads = threadsOf([note('a'), note('b'), note('r1', 'a'), note('r2', 'a'), note('r3', 'b')]);
    expect(threads.map((t) => t.root.id)).toEqual(['a', 'b']);
    expect(threads[0].replies.map((n) => n.id)).toEqual(['r1', 'r2']);
    expect(threads[1].replies.map((n) => n.id)).toEqual(['r3']);
  });

  it('a reply whose parent is gone is a thread of its own', () => {
    const threads = threadsOf([note('r', 'missing')]);
    expect(threads).toHaveLength(1);
    expect(threads[0].root.id).toBe('r');
    expect(threads[0].replies).toEqual([]);
  });

  it('a reply to a reply stays in the same thread', () => {
    const threads = threadsOf([note('a'), note('b', 'a'), note('c', 'b')]);
    expect(threads).toHaveLength(1);
    expect(threads[0].root.id).toBe('a');
    expect(threads[0].replies.map((n) => n.id)).toEqual(['b', 'c']);
  });

  it('plain notes are all roots', () => {
    expect(threadsOf([note('a'), note('b')]).map((t) => t.root.id)).toEqual(['a', 'b']);
  });
});
