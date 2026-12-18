import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/svelte';
import { get } from 'svelte/store';
import { doc } from '../../src/stores/doc';
import { currentViewerRoot } from '../../src/stores/annots';
import Viewer from '../../src/components/Viewer.svelte';

describe('Viewer', () => {
  it('shows an empty-state hint when doc is null', () => {
    doc.set(null);
    render(Viewer);
    expect(screen.getByText(/Open a markdown file/i)).toBeInTheDocument();
  });

  it('renders the doc html when a doc is set', () => {
    doc.set({
      path: '/tmp/a.md',
      dir: '/tmp',
      sha256: 'abc',
      bytes: 0,
      markdown: '',
      html: '<h1 data-block-id="h:1">Hello</h1>',
      plaintext: 'Hello',
      blocks: ['h:1'],
      sidecarRaw: null,
    });
    render(Viewer);
    expect(screen.getByText('Hello')).toBeInTheDocument();
    expect(screen.getByText('Hello').getAttribute('data-block-id')).toBe('h:1');
  });

  it('publishes viewer root element to currentViewerRoot store after mount', async () => {
    doc.set({
      path: '/tmp/a.md', dir: '/tmp', sha256: 'abc', bytes: 0, markdown: '',
      html: '<p data-block-id="p:1">hello</p>', plaintext: 'hello', blocks: ['p:1'],
      sidecarRaw: null,
    });
    render(Viewer);
    // Wait a tick for the $effect to run.
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(get(currentViewerRoot)).not.toBeNull();
  });
});

describe('Viewer line numbers', () => {
  it('Always shows the column in reading mode instead of the hover hint', async () => {
    const { settings } = await import('../../src/stores/settings');
    const { DEFAULT_SETTINGS } = await import('../../src/lib/settings-schema');
    settings.set({ ...DEFAULT_SETTINGS, editLineNumbers: 'always', showSourceLines: true });
    doc.set({
      path: '/tmp/a.md', dir: '/tmp', sha256: 'abc', bytes: 0, markdown: 'hello\n',
      html: '<p data-block-id="p:1" data-src="1-1">hello</p>', plaintext: 'hello', blocks: ['p:1'],
      sidecarRaw: null,
    });
    const { container } = render(Viewer);
    await new Promise((r) => setTimeout(r, 0));
    expect(container.querySelector('.line-numbers')).not.toBeNull();
    expect(container.querySelector('.source-line-hint')).toBeNull();
    settings.set({ ...DEFAULT_SETTINGS });
  });

  it('around the cursor leaves reading mode as it was', async () => {
    const { settings } = await import('../../src/stores/settings');
    const { DEFAULT_SETTINGS } = await import('../../src/lib/settings-schema');
    settings.set({ ...DEFAULT_SETTINGS });
    doc.set({
      path: '/tmp/a.md', dir: '/tmp', sha256: 'abc', bytes: 0, markdown: 'hello\n',
      html: '<p data-block-id="p:1" data-src="1-1">hello</p>', plaintext: 'hello', blocks: ['p:1'],
      sidecarRaw: null,
    });
    const { container } = render(Viewer);
    await new Promise((r) => setTimeout(r, 0));
    expect(container.querySelector('.line-numbers')).toBeNull();
  });
});
