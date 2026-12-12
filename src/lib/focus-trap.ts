// A Svelte action for dialogs: what is inside gets the focus when it opens
// (unless something in it already has it), Tab and Shift+Tab stay inside,
// and closing puts focus back where it was.
//
//   <div role="dialog" aria-modal="true" use:focusTrap>

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function focusTrap(node: HTMLElement) {
  const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  if (!node.hasAttribute('tabindex')) node.tabIndex = -1;

  // What can take focus, hidden things aside. A test environment has no
  // layout (nothing has a box), so then everything counts.
  const items = (): HTMLElement[] => {
    const all = Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE));
    const shown = all.filter((el) => el.getClientRects().length > 0);
    return shown.length > 0 ? shown : all;
  };

  function onKeydown(e: KeyboardEvent): void {
    if (e.key !== 'Tab') return;
    const list = items();
    if (list.length === 0) return;
    const first = list[0];
    const last = list[list.length - 1];
    const at = document.activeElement;
    // Also when focus is outside already (a click on the scrim leaves it on
    // body): Tab must come back in, not walk the page behind.
    const inside = at instanceof HTMLElement && node.contains(at);
    if (!inside || at === node) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    } else if (e.shiftKey && at === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && at === last) {
      e.preventDefault();
      first.focus();
    }
  }

  node.addEventListener('keydown', onKeydown);
  // After the dialog's own setup (bind:this and the like).
  void Promise.resolve().then(() => {
    if (!node.isConnected || node.contains(document.activeElement)) return;
    (items()[0] ?? node).focus();
  });

  return {
    destroy() {
      node.removeEventListener('keydown', onKeydown);
      // Only if the dialog still had it: another dialog may have taken over.
      if (!node.contains(document.activeElement)) return;
      previous?.focus?.();
    },
  };
}
