import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../src/lib/tauri-api', () => ({ loadCssSnippets: vi.fn() }));

import { loadCssSnippets } from '../../src/lib/tauri-api';
import { loadSnippets } from '../../src/stores/snippets';

const styles = () => Array.from(document.querySelectorAll('style[data-rmd-snippet]'));

beforeEach(() => {
  for (const s of styles()) s.remove();
  vi.clearAllMocks();
});

describe('loadSnippets', () => {
  it('puts each snippet in the page as its own style', async () => {
    vi.mocked(loadCssSnippets).mockResolvedValue([
      { name: 'a.css', css: 'p { color: red }' },
      { name: 'b.css', css: 'h1 { color: blue }' },
    ]);
    await loadSnippets();
    expect(styles()).toHaveLength(2);
    expect(styles().map((s) => s.textContent).join('\n')).toContain('p { color: red }');
    expect(styles().map((s) => s.textContent).join('\n')).toContain('h1 { color: blue }');
  });

  it('reloading replaces them instead of piling up', async () => {
    vi.mocked(loadCssSnippets).mockResolvedValue([{ name: 'a.css', css: 'p { color: red }' }]);
    await loadSnippets();
    vi.mocked(loadCssSnippets).mockResolvedValue([{ name: 'b.css', css: 'p { color: blue }' }]);
    await loadSnippets();
    expect(styles()).toHaveLength(1);
    expect(styles()[0].textContent).toContain('blue');
  });

  it('a failure to read them changes nothing', async () => {
    vi.mocked(loadCssSnippets).mockRejectedValue(new Error('no folder'));
    await loadSnippets();
    expect(styles()).toHaveLength(0);
  });
});
