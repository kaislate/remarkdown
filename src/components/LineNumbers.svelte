<!-- src/components/LineNumbers.svelte -->
<script lang="ts">
  // The line-number column: a quiet ornament in the page's side margin.
  // Presentation only — the editor (or the reader) works out which numbers
  // go where (line-numbers-layout.ts) and hands them in. Each number sits
  // at its row and eases to its new size and place when the caret moves;
  // a move in the middle of an ease just turns it toward the new target.
  import { fly } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import type { ShownLine } from '../lib/line-numbers-layout';

  interface Props {
    lines: ShownLine[];
    side: 'left' | 'right';
    // Faint while the editor doesn't have the focus.
    dimmed: boolean;
  }
  let { lines, side, dimmed }: Props = $props();

  const reduced = () =>
    typeof window !== 'undefined'
    && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;

  // A number arriving grows in from small; one leaving shrinks away.
  function pop(_node: Element, { scale, opacity }: { scale: number; opacity: number }) {
    return {
      duration: reduced() ? 0 : 240,
      easing: cubicOut,
      css: (t: number) => `transform: scale(${scale * (0.55 + 0.45 * t)}); opacity: ${opacity * t}`,
    };
  }
</script>

<div
  class="line-numbers"
  class:dimmed
  data-side={side}
  aria-hidden="true"
  transition:fly={{ x: side === 'left' ? -6 : 6, duration: reduced() ? 0 : 260, easing: cubicOut }}
>
  {#each lines as l (l.line)}
    <div class="row" style:transform={`translateY(${l.y}px)`}>
      <span
        class="num"
        class:current={l.current}
        style:transform={`scale(${l.scale})`}
        style:opacity={l.opacity}
        transition:pop={{ scale: l.scale, opacity: l.opacity }}
      >{l.line}</span>
    </div>
  {/each}
</div>

<style>
  .line-numbers {
    position: absolute;
    top: 0;
    bottom: 0;
    /* The page's side margin (48px), the numbers kept clear of the text. */
    width: 48px;
    pointer-events: none;
    user-select: none;
    z-index: 1;
    transition: opacity 320ms ease;
  }
  .line-numbers[data-side='left'] { left: 0; }
  .line-numbers[data-side='right'] { right: 0; }
  .line-numbers.dimmed { opacity: 0.25; }

  .row {
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    height: 0;
    display: flex;
    align-items: center;
    transition: transform 220ms cubic-bezier(0.22, 0.9, 0.3, 1);
    will-change: transform;
  }
  .line-numbers[data-side='left'] .row { justify-content: flex-end; right: 14px; }
  .line-numbers[data-side='right'] .row { justify-content: flex-start; left: 14px; }

  .num {
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    font-size: 13px;
    line-height: 1;
    letter-spacing: 0.02em;
    color: var(--fg-2);
    transition:
      transform 240ms cubic-bezier(0.22, 0.9, 0.3, 1),
      opacity 240ms ease,
      color 240ms ease;
  }
  .line-numbers[data-side='left'] .num { transform-origin: right center; }
  .line-numbers[data-side='right'] .num { transform-origin: left center; }
  .num.current {
    color: var(--accent);
    font-weight: 600;
    text-shadow: 0 0 12px color-mix(in srgb, var(--accent) 35%, transparent);
  }

  @media (prefers-reduced-motion: reduce) {
    .row, .num { transition: opacity 120ms ease, color 120ms ease; }
  }
</style>
