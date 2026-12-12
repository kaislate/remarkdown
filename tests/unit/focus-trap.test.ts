import { describe, it, expect } from 'vitest';
import { focusTrap } from '../../src/lib/focus-trap';

function dialog(): { node: HTMLElement; cleanup: { destroy(): void } } {
  const node = document.createElement('div');
  node.innerHTML = '<button>a</button><button>b</button><button>c</button>';
  document.body.appendChild(node);
  const cleanup = focusTrap(node) as { destroy(): void };
  return { node, cleanup };
}

const tab = (node: HTMLElement, shiftKey = false) =>
  node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true }));

describe('focusTrap', () => {
  it('puts the focus on the first thing inside', async () => {
    const { node, cleanup } = dialog();
    await Promise.resolve();
    expect(document.activeElement?.textContent).toBe('a');
    cleanup.destroy();
    node.remove();
  });

  it('keeps Tab inside, wrapping both ways', async () => {
    const { node, cleanup } = dialog();
    await Promise.resolve();
    const [a, , c] = Array.from(node.querySelectorAll('button'));
    c.focus();
    tab(node);
    expect(document.activeElement).toBe(a);
    a.focus();
    tab(node, true);
    expect(document.activeElement).toBe(c);
    cleanup.destroy();
    node.remove();
  });

  it('gives the focus back to where it was', async () => {
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    outside.focus();
    const { node, cleanup } = dialog();
    await Promise.resolve();
    expect(document.activeElement).not.toBe(outside);
    cleanup.destroy();
    expect(document.activeElement).toBe(outside);
    node.remove();
    outside.remove();
  });
});
