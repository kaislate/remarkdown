import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/svelte';
import LineNumbers from '../../src/components/LineNumbers.svelte';
import { shownLines } from '../../src/lib/line-numbers-layout';

const lines = shownLines(
  Array.from({ length: 30 }, (_, i) => ({ line: i + 1, y: i * 24 })),
  12,
  'cursor',
);

describe('LineNumbers', () => {
  it('draws one number per line, the current one marked', () => {
    const { container } = render(LineNumbers, { lines, side: 'left', dimmed: false });
    const nums = [...container.querySelectorAll('.num')];
    expect(nums.map((n) => n.textContent)).toEqual(lines.map((l) => String(l.line)));
    expect(container.querySelector('.num.current')?.textContent).toBe('12');
  });

  it('is decoration only, on the chosen side', () => {
    const { container } = render(LineNumbers, { lines, side: 'right', dimmed: false });
    const layer = container.querySelector('.line-numbers')!;
    expect(layer.getAttribute('aria-hidden')).toBe('true');
    expect(layer.getAttribute('data-side')).toBe('right');
  });

  it('dims when asked', () => {
    const { container } = render(LineNumbers, { lines, side: 'left', dimmed: true });
    expect(container.querySelector('.line-numbers')!.classList.contains('dimmed')).toBe(true);
  });
});
