import { describe, it, expect, beforeEach } from 'vitest';
import { render as mount } from '@testing-library/svelte';
import { tick } from 'svelte';
import ReaderLineNumbers from '../../src/components/ReaderLineNumbers.svelte';
import { render } from '../../src/lib/MarkdownRenderer';

let article: HTMLElement;

beforeEach(async () => {
  document.body.innerHTML = '';
  article = document.createElement('article');
  article.innerHTML = (await render(['# Title', '', 'One', 'two', '', '- a', '- b'].join('\n'))).html;
  document.body.append(article);
  // jsdom has no layout: give each stamped block its own row.
  let row = 0;
  for (const el of article.querySelectorAll<HTMLElement>('[data-src]')) {
    const top = row++ * 30;
    el.getBoundingClientRect = () => ({ top, bottom: top + 24, height: 24, left: 0, right: 100, width: 100, x: 0, y: top, toJSON() {} }) as DOMRect;
  }
});

describe('reading mode line numbers', () => {
  it("numbers every block from the file's lines", async () => {
    const { container } = mount(ReaderLineNumbers, { root: article, side: 'left' });
    await tick();
    const nums = [...container.querySelectorAll('.num')].map((n) => n.textContent);
    expect(nums).toContain('1');
    expect(nums).toContain('3');
    expect(nums).toContain('7');
    expect(container.querySelector('.num.current')).toBeNull();
  });

  it('sits on the chosen side', async () => {
    const { container } = mount(ReaderLineNumbers, { root: article, side: 'right' });
    await tick();
    expect(container.querySelector('.line-numbers')!.getAttribute('data-side')).toBe('right');
  });
});
