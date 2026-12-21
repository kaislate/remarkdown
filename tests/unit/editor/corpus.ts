// Shared test documents for the editor's serializer and line-map tests.
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(__dirname, '../../..');

export function readMd(path: string): string {
  return readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
}

// Markdown the e2e specs open: every quoted string with a line break in it.
export function e2eDocs(): string[] {
  const dir = resolve(ROOT, 'tests/e2e');
  const out: string[] = [];
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.spec.ts'))) {
    const src = readFileSync(resolve(dir, f), 'utf8');
    const literals = [
      ...src.matchAll(/'(?:[^'\\\n]|\\.)*\\n(?:[^'\\\n]|\\.)*'/g),
      ...src.matchAll(/`(?:[^`\\$]|\\.)*\n(?:[^`\\$]|\\.)*`/g),
    ];
    for (const m of literals) {
      try {
        const value = new Function(`return ${m[0]};`)() as unknown;
        if (typeof value === 'string' && value.trim()) out.push(value);
      } catch {
        // not a plain literal
      }
    }
  }
  return out;
}

export function corpus(): Array<[string, string]> {
  const docs: Array<[string, string]> = [];
  const fixtures = resolve(ROOT, 'tests/fixtures');
  for (const f of readdirSync(fixtures).filter((n) => n.endsWith('.md'))) {
    docs.push([`fixtures/${f}`, readMd(resolve(fixtures, f))]);
  }
  for (const f of ['examples/welcome.md', 'README.md', 'CHANGELOG.md', 'RELEASING.md']) {
    docs.push([f, readMd(resolve(ROOT, f))]);
  }
  e2eDocs().forEach((md, i) => docs.push([`e2e#${i}`, md]));
  return docs;
}

// One long list (a changelog or outline): a single top-level block.
export function bigList(items: number): string {
  const out: string[] = [];
  for (let i = 0; i < items; i++) {
    out.push(`- item ${i} with **bold** words and a [link](https://example.com/${i}) here`);
    if (i % 7 === 0) out.push(`  - nested ${i}! [after a bang](https://example.com/n${i})`);
    // A literal backslash, a bang, then a link: only the last two
    // characters written decide whether the bang gets escaped.
    if (i % 3 === 0) out.push(`  - tail ${'x'.repeat(i % 29)}\\\\\\![l${i}](u${i})`);
    if (i % 11 === 0) out.push(`  1. ordered ${i}\\![not an image](x)`);
    if (i % 13 === 0) out.push(`  > quoted ${i}\n  > second line`);
    if (i % 17 === 0) out.push('  ```js\n  const v = ' + i + ';\n  ```');
  }
  return out.join('\n') + '\n';
}
