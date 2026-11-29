import { describe, it, expect, beforeEach } from 'vitest';
import { render as mount, fireEvent } from '@testing-library/svelte';
import SourceLineHint from '../../src/components/SourceLineHint.svelte';
import { render } from '../../src/lib/MarkdownRenderer';

let article: HTMLElement;

beforeEach(async () => {
  document.body.innerHTML = '';
  article = document.createElement('article');
  article.innerHTML = (await render(['# Title', '', 'One', 'two', '', '- a', '- **b**'].join('\n'))).html;
  document.body.append(article);
});

describe('source lines on hover', () => {
  it('names the lines of the block under the pointer', async () => {
    const r = mount(SourceLineHint, { root: article });
    await fireEvent.pointerOver(article.querySelector('p')!);
    expect(r.getByText('Lines 3–4')).toBeTruthy();
    await fireEvent.pointerOver(article.querySelector('strong')!);
    expect(r.getByText('Line 7')).toBeTruthy();
  });

  it('goes away when the pointer leaves the page', async () => {
    const r = mount(SourceLineHint, { root: article });
    await fireEvent.pointerOver(article.querySelector('h1')!);
    expect(r.getByText('Line 1')).toBeTruthy();
    await fireEvent.pointerLeave(article);
    expect(r.queryByText('Line 1')).toBeNull();
  });
});
