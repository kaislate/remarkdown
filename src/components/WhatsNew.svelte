<script lang="ts">
  // "What's new in remarkdown": shown once after updating (App.svelte),
  // and from Settings → About. A few pages, each a picture and a short
  // explanation, some with a way to try it there and then. However it's
  // closed, this version counts as seen.
  //
  // The same dialog walks through "Saving, versions & packages"
  // (lib/guides.ts), opened from the menu and Commands….
  import { closeModal, activeModal } from '../stores/modals';
  import { settings, updateSettings } from '../stores/settings';
  import { goToOpen } from '../stores/go-to';
  import { historyOpen } from '../stores/ui';
  import { whatsNewPages, ALSO_NEW, WHATS_NEW_VERSION } from '../lib/whats-new';
  import { savingGuidePages, SAVING_GUIDE_TITLE } from '../lib/guides';
  import Depiction from './settings/Depiction.svelte';
  import { focusTrap } from '../lib/focus-trap';
  import type { Settings } from '../lib/settings-schema';

  const isWhatsNew = $derived($activeModal?.kind === 'whats-new');
  const isGuide = $derived($activeModal?.kind === 'saving-guide');
  const isOpen = $derived(isWhatsNew || isGuide);
  const pages = $derived(isWhatsNew ? whatsNewPages() : isGuide ? savingGuidePages() : []);
  const heading = $derived(isGuide ? SAVING_GUIDE_TITLE : `What's new in remarkdown ${WHATS_NEW_VERSION}`);
  let index = $state(0);
  const page = $derived(pages[index]);
  const last = $derived(index === pages.length - 1);

  $effect(() => {
    if (isOpen) index = 0;
  });

  function close() {
    if (isWhatsNew) updateSettings({ whatsNewSeen: WHATS_NEW_VERSION });
    closeModal();
  }

  function tryGoTo() {
    close();
    goToOpen.set(true);
  }

  // The guide's "try it" buttons: close, then do it.
  function tryIt(run: () => void) {
    close();
    run();
  }
  const newDocument = () => void import('../lib/doc-actions').then((m) => m.newDocument());
  const saveAs = () => void import('../lib/doc-actions').then((m) => m.saveDocumentAs());
  const openHistory = () => historyOpen.set(true);
  const exportPackage = () => void import('../lib/package').then((m) => m.exportCurrentDocument());

  // A page's choice between a setting's options (as in Settings).
  const LINE_NUMBER_MODES = [
    { value: 'off', label: 'Off' },
    { value: 'cursor', label: 'Around the cursor' },
    { value: 'always', label: 'Always' },
  ];
  const LINE_NUMBER_SIDES = [
    { value: 'left', label: 'Left' },
    { value: 'right', label: 'Right' },
  ];

  function onKeydown(e: KeyboardEvent) {
    if (!isOpen) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'ArrowRight' && !last) {
      index += 1;
    } else if (e.key === 'ArrowLeft' && index > 0) {
      index -= 1;
    }
  }
</script>

<svelte:window onkeydown={onKeydown} />

{#snippet choices(label: string, options: { value: string; label: string }[], current: string, pick: (v: string) => void)}
  <div class="choices" role="radiogroup" aria-label={label}>
    {#each options as o (o.value)}
      <button role="radio" aria-checked={current === o.value} onclick={() => pick(o.value)}>{o.label}</button>
    {/each}
  </div>
{/snippet}

{#if isOpen && page}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div class="scrim" onclick={close} role="presentation">
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="whats-new glass"
      role="dialog" use:focusTrap
      aria-modal="true"
      aria-labelledby="whats-new-title"
      tabindex="-1"
      onclick={(e) => e.stopPropagation()}
    >
      <header>
        <h2 id="whats-new-title">{heading}</h2>
        <button class="close" aria-label="Close" onclick={close}>×</button>
      </header>

      <div class="page">
        <div class="picture">
          <Depiction
            name={page.depiction}
            playing
            value={page.depiction === 'line-numbers-side' ? $settings.lineNumbersSide : $settings.showSourceLines}
          />
        </div>
        <h3>{page.title}</h3>
        <p>{page.body}</p>
        {#if page.example}<code class="example">{page.example}</code>{/if}
        {#if page.action === 'go-to'}
          <button class="secondary" onclick={tryGoTo}>Try Go to…</button>
        {:else if page.action === 'line-numbers'}
          <label class="switch-row">
            <span>Show line numbers on hover</span>
            <button
              class="switch"
              role="switch"
              aria-label="Show line numbers on hover"
              aria-checked={$settings.showSourceLines}
              onclick={() => updateSettings({ showSourceLines: !$settings.showSourceLines })}
            ><span class="knob"></span></button>
          </label>
        {:else if page.action === 'edit-line-numbers'}
          {@render choices('Line numbers while editing', LINE_NUMBER_MODES, $settings.editLineNumbers, (v) => updateSettings({ editLineNumbers: v as Settings['editLineNumbers'] }))}
        {:else if page.action === 'line-numbers-side'}
          {@render choices('Line numbers side', LINE_NUMBER_SIDES, $settings.lineNumbersSide, (v) => updateSettings({ lineNumbersSide: v as Settings['lineNumbersSide'] }))}
        {:else if page.action === 'autosave'}
          <label class="switch-row">
            <span>Save edits automatically</span>
            <button
              class="switch"
              role="switch"
              aria-label="Save edits automatically"
              aria-checked={$settings.autosaveEdits}
              onclick={() => updateSettings({ autosaveEdits: !$settings.autosaveEdits })}
            ><span class="knob"></span></button>
          </label>
        {:else if page.action === 'new-document'}
          <button class="secondary" onclick={() => tryIt(newDocument)}>Start a new document</button>
        {:else if page.action === 'save-as'}
          <button class="secondary" onclick={() => tryIt(saveAs)}>Save as…</button>
        {:else if page.action === 'history'}
          <button class="secondary" onclick={() => tryIt(openHistory)}>Open Version history</button>
        {:else if page.action === 'export-package'}
          <button class="secondary" onclick={() => tryIt(exportPackage)}>Export this document as a package…</button>
        {/if}
        {#if last && isWhatsNew}<p class="also">{ALSO_NEW}</p>{/if}
      </div>

      <footer>
        <div class="dots" aria-label={`Page ${index + 1} of ${pages.length}`} role="img">
          {#each pages as p, i (p.id)}<span class="dot" class:on={i === index}></span>{/each}
        </div>
        <div class="buttons">
          {#if index > 0}<button class="cancel" onclick={() => (index -= 1)}>Back</button>{/if}
          {#if last}
            <button class="primary" onclick={close}>Got it</button>
          {:else}
            <button class="primary" onclick={() => (index += 1)}>Next</button>
          {/if}
        </div>
      </footer>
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
  .whats-new {
    width: min(460px, calc(100vw - 32px));
    max-height: 88vh;
    padding: 18px 22px;
    display: flex;
    flex-direction: column;
    gap: 14px;
    overflow-y: auto;
    background:
      linear-gradient(var(--bg-1), var(--bg-1)),
      var(--glass-fill);
  }
  header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
  }
  h2 {
    margin: 0;
    font-family: var(--font-sans);
    font-size: 15px;
    font-weight: 500;
    color: var(--fg-0);
  }
  .close {
    background: transparent;
    border: 0;
    color: var(--fg-2);
    font-size: 20px;
    cursor: pointer;
    padding: 2px 6px;
    line-height: 1;
  }
  .close:hover { color: var(--fg-0); }

  .page {
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-height: 300px;
  }
  .picture :global(svg) {
    display: block;
    width: 100%;
    height: auto;
    max-height: 190px;
  }
  h3 {
    margin: 4px 0 0;
    font-family: var(--font-sans);
    font-size: 16px;
    font-weight: 600;
    color: var(--fg-0);
  }
  p {
    margin: 0;
    font-family: var(--font-sans);
    font-size: 13.5px;
    line-height: 1.5;
    color: var(--fg-1);
  }
  .example {
    align-self: flex-start;
    font-family: var(--font-mono);
    font-size: 12px;
    color: var(--accent);
    background: var(--accent-soft);
    padding: 2px 8px;
    border-radius: 4px;
  }
  .also {
    margin-top: 6px;
    font-size: 12px;
    color: var(--fg-2);
  }

  .choices {
    align-self: flex-start;
    display: flex;
    padding: 2px;
    gap: 2px;
    border: 1px solid var(--glass-border);
    border-radius: 8px;
    background: var(--bg-2);
  }
  .choices button {
    font-family: var(--font-sans);
    font-size: 13px;
    padding: 5px 12px;
    border: 1px solid transparent;
    border-radius: 6px;
    background: transparent;
    color: var(--fg-1);
    cursor: pointer;
  }
  .choices button:hover { color: var(--fg-0); }
  .choices button[aria-checked='true'] {
    background: var(--accent-soft);
    border-color: var(--accent);
    color: var(--fg-0);
  }
  .choices button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .switch-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    font-family: var(--font-sans);
    font-size: 13px;
    color: var(--fg-1);
  }
  .switch {
    position: relative;
    width: 36px;
    height: 20px;
    border-radius: 10px;
    border: 1px solid var(--glass-border);
    background: var(--bg-2);
    cursor: pointer;
    padding: 0;
    flex: none;
  }
  .switch .knob {
    position: absolute;
    top: 2px;
    left: 2px;
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: var(--fg-2);
    transition: transform 0.15s ease, background 0.15s ease;
  }
  .switch[aria-checked='true'] { background: var(--accent-soft); border-color: var(--accent); }
  .switch[aria-checked='true'] .knob { transform: translateX(16px); background: var(--accent); }

  footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .dots { display: flex; gap: 6px; }
  .dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--fg-2);
    opacity: 0.35;
  }
  .dot.on { background: var(--accent); opacity: 1; }
  .buttons { display: flex; gap: 8px; }
  button.primary,
  button.secondary,
  button.cancel {
    font-family: var(--font-sans);
    font-size: 13px;
    padding: 6px 14px;
    border-radius: 6px;
    cursor: pointer;
  }
  button.primary {
    border: 1px solid var(--accent);
    background: var(--accent);
    color: #fff;
  }
  button.secondary {
    align-self: flex-start;
    border: 1px solid var(--accent-soft);
    background: transparent;
    color: var(--accent);
  }
  button.cancel {
    border: 1px solid var(--glass-border);
    background: transparent;
    color: var(--fg-1);
  }
  @media (prefers-reduced-motion: reduce) {
    .switch .knob { transition: none; }
  }
</style>
