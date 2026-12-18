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

describe('reading mode line numbers on a long page', () => {
  function longPage(blocks: number) {
    document.body.innerHTML = '';
    const scroll = document.createElement('div');
    scroll.className = 'scroll';
    scroll.getBoundingClientRect = () => ({ top: 0, bottom: 600, height: 600, left: 0, right: 800, width: 800, x: 0, y: 0, toJSON() {} }) as DOMRect;
    const page = document.createElement('article');
    for (let i = 0; i < blocks; i++) {
      const p = document.createElement('p');
      p.setAttribute('data-src', `${i * 2 + 1}-${i * 2 + 1}`);
      p.textContent = `para ${i}`;
      const top = i * 30;
      p.getBoundingClientRect = () => ({ top: top - offset.value, bottom: top - offset.value + 24, height: 24, left: 0, right: 100, width: 100, x: 0, y: top, toJSON() {} }) as DOMRect;
      page.append(p);
    }
    scroll.append(page);
    document.body.append(scroll);
    return { scroll, page };
  }
  const offset = { value: 0 };
  const settle = () => new Promise((r) => setTimeout(r, 40));

  it('draws only the numbers near the visible part of the page', async () => {
    offset.value = 0;
    const { page } = longPage(1000);
    const { container } = mount(ReaderLineNumbers, { root: page, side: 'left' });
    await settle();
    const nums = () => [...container.querySelectorAll('.num')].map((n) => Number(n.textContent));
    expect(nums()).toContain(1);
    expect(nums().length).toBeLessThan(80);
    expect(nums()).not.toContain(1999);
  });

  it('follows the page as it scrolls', async () => {
    offset.value = 0;
    const { scroll, page } = longPage(1000);
    const { container } = mount(ReaderLineNumbers, { root: page, side: 'left' });
    await settle();
    // Scrolled 15000px down: the page (and the column with it) moved up.
    offset.value = 15000;
    const anchor = container.querySelector('.reader-line-numbers') as HTMLElement;
    anchor.getBoundingClientRect = () => ({ top: -15000, bottom: 0, height: 0, left: 0, right: 0, width: 0, x: 0, y: -15000, toJSON() {} }) as DOMRect;
    scroll.dispatchEvent(new Event('scroll'));
    await settle();
    const nums = [...container.querySelectorAll('.num')].map((n) => Number(n.textContent));
    expect(nums).toContain(1001); // block 500, at 15000px
    expect(nums).not.toContain(1);
  });
});
