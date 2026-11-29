<script lang="ts">
  // "Show line numbers on hover": a faint "Lines 133–140" in the left
  // margin beside the block under the pointer — the lines of the file it
  // was made from (lib/source-lines.ts), for matching what another app or
  // an assistant points at. Only ever beside one block, only while pointed
  // at, so the page stays a page. Not mounted while editing.
  import { linesOf, type Lines } from '../lib/source-lines';

  interface Props {
    root: HTMLElement;
  }
  let { root }: Props = $props();

  let shown = $state<{ lines: Lines; top: number; left: number } | null>(null);

  const label = (l: Lines) => (l[0] === l[1] ? `Line ${l[0]}` : `Lines ${l[0]}–${l[1]}`);

  $effect(() => {
    const el = root;
    const onOver = (e: PointerEvent) => {
      const target = e.target as Element | null;
      const lines = linesOf(target, el);
      if (!lines) {
        shown = null;
        return;
      }
      const block = target!.closest('[data-src]')!;
      const r = block.getBoundingClientRect();
      shown = { lines, top: r.top, left: el.getBoundingClientRect().left };
    };
    const hide = () => {
      shown = null;
    };
    el.addEventListener('pointerover', onOver);
    el.addEventListener('pointerleave', hide);
    // The page moved under the label: drop it until the pointer moves on.
    const scroller = el.closest('.scroll');
    scroller?.addEventListener('scroll', hide, { passive: true });
    return () => {
      el.removeEventListener('pointerover', onOver);
      el.removeEventListener('pointerleave', hide);
      scroller?.removeEventListener('scroll', hide);
    };
  });
</script>

{#if shown}
  <div class="source-line-hint" style:top={`${shown.top}px`} style:left={`${shown.left}px`} aria-hidden="true">
    {label(shown.lines)}
  </div>
{/if}

<style>
  .source-line-hint {
    position: fixed;
    transform: translateX(calc(-100% - 14px));
    padding-top: 0.2em;
    font-family: var(--font-mono);
    font-size: 11px;
    line-height: 1.4;
    color: var(--fg-2);
    opacity: 0.7;
    white-space: nowrap;
    pointer-events: none;
    user-select: none;
    z-index: 5;
  }
</style>
