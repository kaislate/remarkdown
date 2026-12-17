// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// Lightning CSS (Vite's CSS minifier) treats a later -webkit-backdrop-filter
// as replacing an earlier backdrop-filter in the same rule and keeps only the
// prefixed one, which WebView2 (Chromium, the Windows app) ignores: the
// glass menus lost their frosting on Windows that way. So in every rule the
// prefixed declaration must come first.

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return files(p);
    return /\.(css|svelte)$/.test(e.name) ? [p] : [];
  });
}

function misordered(css: string): string[] {
  const bad: string[] = [];
  // Innermost declaration blocks only: nothing nested inside them.
  for (const m of css.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    const body = m[2];
    const plain = body.search(/(^|[;\s])backdrop-filter\s*:/);
    const prefixed = body.search(/-webkit-backdrop-filter\s*:/);
    if (plain !== -1 && prefixed !== -1 && plain < prefixed) bad.push(m[1].trim());
  }
  return bad;
}

describe('backdrop-filter declarations', () => {
  it('the check catches the order the minifier collapses', () => {
    expect(misordered('.a { backdrop-filter: blur(2px); -webkit-backdrop-filter: blur(2px); }')).toEqual(['.a']);
    expect(misordered('.a { -webkit-backdrop-filter: blur(2px); backdrop-filter: blur(2px); }')).toEqual([]);
  });

  it('put -webkit-backdrop-filter before backdrop-filter everywhere in src', () => {
    const bad = files('src').flatMap((f) => misordered(readFileSync(f, 'utf8')).map((sel) => `${f}: ${sel}`));
    expect(bad).toEqual([]);
  });
});
