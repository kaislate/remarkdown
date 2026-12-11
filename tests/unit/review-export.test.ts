import { describe, it, expect } from 'vitest';
import { buildReviewMarkdown, mergeReview, parseReviewMarkdown, reviewPathFor } from '../../src/lib/review-export';
import type { Annotation } from '../../src/lib/schema';

const anchor = { text: 'the words', prefix: 'before ', suffix: ' after', blockHint: 'p:1' };
const created = { createdAt: '2026-12-10T00:00:00Z', updatedAt: '2026-12-10T00:00:00Z' };

const note = (id: string, body: string, extra: Record<string, unknown> = {}): Annotation =>
  ({ id, type: 'note', anchor, body, ...created, ...extra }) as Annotation;
const highlight = (id: string, extra: Record<string, unknown> = {}): Annotation =>
  ({ id, type: 'highlight', color: '#ffd25a', anchor, ...created, ...extra }) as Annotation;

describe('reviewPathFor', () => {
  it('puts the review beside the document, with a .md name', () => {
    expect(reviewPathFor('C:\\docs\\notes.md')).toBe('C:\\docs\\notes.review.md');
    expect(reviewPathFor('/home/me/a.markdown')).toBe('/home/me/a.review.md');
    expect(reviewPathFor('/home/me/noext')).toBe('/home/me/noext.review.md');
  });
});

describe('the review file round trip', () => {
  it('reads back exactly what it wrote', () => {
    const list = [note('n1', 'Check this'), highlight('h1')];
    const parsed = parseReviewMarkdown(buildReviewMarkdown('C:\\docs\\notes.md', list));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.annotations).toEqual(list);
  });

  it('keeps metadata a tool attached, known or not', () => {
    const list = [note('n1', 'mine', { author: 'ai', status: 'resolved', tags: ['q'], lines: [4, 6], confidence: 0.5 })];
    const parsed = parseReviewMarkdown(buildReviewMarkdown('/a.md', list));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.annotations[0]).toMatchObject({ author: 'ai', status: 'resolved', tags: ['q'], lines: [4, 6], confidence: 0.5 });
  });

  it('is readable prose too: what each annotation is, where and what it says', () => {
    const md = buildReviewMarkdown('/a.md', [note('n', 'My thought', { lines: [4, 6] }), highlight('h', { lines: [9, 9] })]);
    expect(md).toContain('# Review: a.md');
    expect(md).toContain('## 1. note · lines 4-6');
    expect(md).toContain('> the words');
    expect(md).toContain('My thought');
    expect(md).toContain('## 2. highlight · line 9');
  });

  it('refuses what it did not write', () => {
    expect(parseReviewMarkdown('# just a document\n')).toMatchObject({ ok: false });
    expect(parseReviewMarkdown('```json\n{ not json }\n```\n')).toMatchObject({ ok: false });
    expect(parseReviewMarkdown('```json\n{"hello":1}\n```\n')).toMatchObject({ ok: false });
  });

  it('reads the last JSON block, so a quoted one above it is not mistaken for the data', () => {
    const md = ['A document that quotes one:', '', '```json', '{"not":"the data"}', '```', '', ...buildReviewMarkdown('/a.md', [note('n', 'x')]).split('\n')].join('\n');
    const parsed = parseReviewMarkdown(md);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.annotations).toHaveLength(1);
  });
});

describe('mergeReview', () => {
  it('updates the words and status of an annotation we have, keeping its anchor', () => {
    const mine = note('n1', 'old body', { status: 'open' });
    const theirs = { ...mine, body: 'new body', status: 'resolved', anchor: { ...anchor, text: 'somewhere else' } } as Annotation;
    const [merged] = mergeReview([mine], [theirs]);
    expect(merged).toMatchObject({ id: 'n1', body: 'new body', status: 'resolved', anchor: mine.anchor });
  });

  it('adds one we do not have, and leaves the rest as they were', () => {
    const mine = highlight('h1');
    const merged = mergeReview([mine], [note('n2', 'brand new')]);
    expect(merged.map((a) => a.id)).toEqual(['h1', 'n2']);
    expect(merged[0]).toEqual(mine);
  });
});
