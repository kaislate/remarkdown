import { describe, it, expect } from 'vitest';
import { buildAiPrompt } from '../../src/lib/ai-prompt';

describe('buildAiPrompt', () => {
  it('names the file and lines, quotes the selection and adds context and notes', () => {
    const prompt = buildAiPrompt({
      path: 'C:\\docs\\notes.md',
      lines: [4, 6],
      selected: 'the quick brown fox',
      context: 'Before the quick brown fox jumps, after.',
      notes: [
        { kind: 'note', body: 'Is this right?', lines: [4, 6] },
        { kind: 'highlight', body: '“the quick brown fox”', lines: [5, 5] },
      ],
    });
    expect(prompt).toContain('File: C:\\docs\\notes.md:4-6');
    expect(prompt).toContain('> the quick brown fox');
    expect(prompt).toContain('Surrounding text:');
    expect(prompt).toContain('Before the quick brown fox jumps, after.');
    expect(prompt).toContain('- note (lines 4-6): Is this right?');
    expect(prompt).toContain('- highlight (line 5): “the quick brown fox”');
    expect(prompt.endsWith('\n')).toBe(true);
  });

  it('a single line is written as one line, and without a place it names only the file', () => {
    const one = buildAiPrompt({ path: '/a.md', lines: [7, 7], selected: 'x', context: '', notes: [] });
    expect(one).toContain('File: /a.md:7');
    expect(one).not.toContain('7-7');
    const none = buildAiPrompt({ path: '/a.md', lines: null, selected: '', context: 'a paragraph', notes: [] });
    expect(none).toContain('File: /a.md');
    expect(none).not.toContain('Selected text:');
    // The block's text still comes along, as context.
    expect(none).toContain('a paragraph');
  });

  it('quotes each line of a multi-line selection and caps a huge context', () => {
    const prompt = buildAiPrompt({
      path: '/a.md',
      lines: [1, 2],
      selected: 'one\ntwo',
      context: 'x'.repeat(5000),
      notes: [],
    });
    expect(prompt).toContain('> one\n> two');
    expect(prompt).toContain('…');
    expect(prompt.length).toBeLessThan(5000);
  });

  it('does not repeat the selection as context when they are the same', () => {
    const prompt = buildAiPrompt({ path: '/a.md', lines: [1, 1], selected: 'same', context: 'same', notes: [] });
    expect(prompt.match(/same/g)).toHaveLength(1);
  });
});
