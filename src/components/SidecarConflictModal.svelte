<script lang="ts">
  // Shown when saving an annotations file finds that another program changed
  // it. Saving for that tab is paused until the user chooses, so the dialog
  // can't be dismissed without a choice (no Esc, no scrim click).
  import { get } from 'svelte/store';
  import { activeModal, closeModal } from '../stores/modals';
  import { sessions } from '../stores/sessions';
  import { resolveSidecarConflict, type SidecarChoice } from '../lib/save';
  import { focusTrap } from '../lib/focus-trap';

  const session = $derived.by(() => {
    const m = $activeModal;
    if (m?.kind !== 'sidecar-conflict') return null;
    return $sessions.find((s) => s.id === m.sessionId) ?? null;
  });

  // A dialog for a tab that no longer exists would block everything
  // invisibly (shortcuts are ignored while a dialog is open): drop it.
  $effect(() => {
    const m = $activeModal;
    if (m?.kind === 'sidecar-conflict' && !session) closeModal();
  });

  const name = $derived.by(() => {
    if (!session) return '';
    const path = get(session.doc)?.path ?? '';
    return (path.split(/[\\/]/).pop() ?? path).replace(/\.(md|markdown)$/i, '');
  });

  let busy = $state(false);

  async function choose(choice: SidecarChoice) {
    if (!session || busy) return;
    busy = true;
    try {
      await resolveSidecarConflict(session, choice);
    } finally {
      busy = false;
    }
  }
</script>

{#if session}
  <div class="scrim" role="presentation">
    <div
      class="confirm-panel glass"
      role="alertdialog" use:focusTrap
      aria-modal="true"
      aria-labelledby="sidecar-conflict-title"
      aria-describedby="sidecar-conflict-desc"
    >
      <h2 id="sidecar-conflict-title">“{name}”'s annotations were changed by another program</h2>
      <p id="sidecar-conflict-desc">
        Someone or something else saved this document's annotations file while it was open here.
        Your annotations haven't been written over it. Which version do you want?
      </p>
      <p class="kept">
        Nothing is lost either way: keeping yours sets the other version aside next to the
        document first.
      </p>
      <div class="actions">
        <button disabled={busy} onclick={() => choose('theirs')}>Use the other version</button>
        <button class="primary" disabled={busy} onclick={() => choose('keep')}>Keep my version</button>
      </div>
    </div>
  </div>
{/if}

<style>
  .scrim {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.5);
    display: grid;
    place-items: center;
    z-index: 320;
    -webkit-backdrop-filter: blur(2px);
    backdrop-filter: blur(2px);
  }
  .confirm-panel {
    width: min(460px, 90vw);
    padding: 18px 22px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    background:
      linear-gradient(var(--bg-1), var(--bg-1)),
      var(--glass-fill);
  }
  h2 {
    margin: 0;
    font-family: var(--font-sans);
    font-size: 15px;
    font-weight: 500;
    color: var(--fg-0);
  }
  p {
    margin: 0;
    font-family: var(--font-sans);
    font-size: 13px;
    line-height: 1.5;
    color: var(--fg-1);
  }
  .kept {
    font-size: 12px;
    color: var(--fg-2);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 4px;
  }
  .actions button {
    background: var(--glass-fill);
    border: 1px solid var(--glass-border);
    color: var(--fg-1);
    font-family: var(--font-sans);
    font-size: 12px;
    padding: 6px 14px;
    border-radius: 6px;
    cursor: pointer;
  }
  .actions button:hover { color: var(--fg-0); }
  .actions button:disabled { opacity: 0.5; cursor: default; }
  .actions .primary {
    background: var(--accent);
    border-color: var(--accent);
    color: #fff;
  }
  .actions .primary:hover { color: #fff; filter: brightness(1.08); }
</style>
