import { describe, it, expect } from 'vitest';
import { frontMatterFields, setFrontMatterValue, yamlValue } from '../../src/lib/front-matter';

const DOC = 'title: Structure\ntags: [a, b]\n# a comment\nnested:\n  child: 1\n\nother: "quoted: yes"\n';

describe('front matter fields', () => {
  it('lists the top-level name: value lines with their line, and what is plain', () => {
    expect(frontMatterFields(DOC)).toEqual([
      { key: 'title', value: 'Structure', raw: 'Structure', line: 0, complex: false },
      // A list in flow style is not a field to edit as text.
      { key: 'tags', value: '[a, b]', raw: '[a, b]', line: 1, complex: true },
      { key: 'nested', value: '', raw: '', line: 3, complex: true },
      { key: 'other', value: 'quoted: yes', raw: '"quoted: yes"', line: 6, complex: false },
    ]);
  });

  it('changes one value and leaves every other line as written', () => {
    const next = setFrontMatterValue(DOC, 0, 'New title');
    expect(next.split('\n')[0]).toBe('title: New title');
    expect(next.split('\n').slice(1).join('\n')).toBe(DOC.split('\n').slice(1).join('\n'));
  });

  it('is idempotent: writing what a field shows keeps the line', () => {
    const content = 'a: plain\nb: "quoted: yes"\nc: 42\nd: true\n';
    for (const f of frontMatterFields(content)) {
      expect(setFrontMatterValue(content, f.line, f.value)).toBe(content);
    }
  });

  it('quotes a value only when it has to, and leaves booleans and numbers as YAML', () => {
    expect(yamlValue('plain words')).toBe('plain words');
    expect(yamlValue('a: b')).toBe('"a: b"');
    expect(yamlValue('#tag')).toBe('"#tag"');
    expect(yamlValue('true')).toBe('true');
    expect(yamlValue('42')).toBe('42');
    expect(yamlValue('')).toBe('');
    // Quotes inside a plain scalar are fine; one at the start is not.
    expect(yamlValue('say "hi"')).toBe('say "hi"');
    expect(yamlValue('"hi" there')).toBe('"\\"hi\\" there"');
    // A line break would split the block.
    expect(yamlValue('two\nlines')).toBe('two lines');
  });

  it('reads quoted values the way it writes them', () => {
    expect(frontMatterFields('x: "a, b"')[0].value).toBe('a, b');
    expect(frontMatterFields("y: 'it''s'")[0].value).toBe("it's");
    expect(frontMatterFields('z: "a\\"b"')[0].value).toBe('a"b');
  });

  it('keeps CRLF and a missing trailing newline', () => {
    expect(setFrontMatterValue('a: 1\r\nb: 2\r\n', 1, 'x')).toBe('a: 1\r\nb: x\r\n');
    expect(setFrontMatterValue('a: 1\nb: 2', 0, 'z')).toBe('a: z\nb: 2');
  });

  it('does nothing for a line that is not a field', () => {
    expect(setFrontMatterValue(DOC, 2, 'x')).toBe(DOC); // a comment
    expect(setFrontMatterValue(DOC, 99, 'x')).toBe(DOC);
  });
});
