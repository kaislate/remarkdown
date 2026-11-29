import { describe, it, expect, beforeEach } from 'vitest';
import { render as mount, fireEvent } from '@testing-library/svelte';
import { tick } from 'svelte';
import { get } from 'svelte/store';
import GoToBox from '../../src/components/GoToBox.svelte';
import { render } from '../../src/lib/MarkdownRenderer';
import { currentViewerRoot } from '../../src/stores/annots';
import { goToOpen } from '../../src/stores/go-to';
import { editMode } from '../../src/stores/edit-mode';

const DOC = ['# Setup guide', '', 'Intro', '', '## Installing', '', 'Steps', '', '## Troubleshooting', '', 'Help'].join('\n');
let article: HTMLElement;

beforeEach(async () => {
  document.body.innerHTML = '';
  article = document.createElement('article');
  article.innerHTML = (await render(DOC)).html;
  document.body.append(article);
  currentViewerRoot.set(article);
  goToOpen.set(false);
  editMode.set(false);
});

async function openBox() {
  const r = mount(GoToBox);
  goToOpen.set(true);
  await tick();
  return { ...r, input: r.getByRole('textbox', { name: /go to/i }) as HTMLInputElement };
}

describe('Go to…', () => {
  it('shows only when asked for', async () => {
    const r = mount(GoToBox);
    expect(r.queryByRole('textbox')).toBeNull();
    goToOpen.set(true);
    await tick();
    expect(r.getByRole('textbox', { name: /go to/i })).toBeTruthy();
  });

  it('a line number lands on its block and closes', async () => {
    const { input } = await openBox();
    await fireEvent.input(input, { target: { value: '7' } });
    await fireEvent.keyDown(input, { key: 'Enter' });
    expect(article.querySelector('.rmd-arrived')?.textContent).toBe('Steps');
    expect(get(goToOpen)).toBe(false);
  });

  it('part of a heading lists the headings it matches, and Enter takes the first', async () => {
    const r = await openBox();
    await fireEvent.input(r.input, { target: { value: 'troub' } });
    expect(r.getAllByRole('option').map((o) => o.textContent?.trim())).toEqual(['Troubleshooting']);
    await fireEvent.keyDown(r.input, { key: 'Enter' });
    expect(article.querySelector('.rmd-arrived')?.textContent).toBe('Troubleshooting');
  });

  it('says so when there is nothing there, and stays open', async () => {
    const r = await openBox();
    await fireEvent.input(r.input, { target: { value: 'zzz' } });
    await fireEvent.keyDown(r.input, { key: 'Enter' });
    expect(r.getByText(/no line or heading/i)).toBeTruthy();
    expect(get(goToOpen)).toBe(true);
  });

  it('never opens over the editor', async () => {
    editMode.set(true);
    const r = mount(GoToBox);
    goToOpen.set(true);
    await tick();
    expect(r.queryByRole('textbox')).toBeNull();
    expect(get(goToOpen)).toBe(false);
  });

  it('Escape closes it', async () => {
    const { input } = await openBox();
    await fireEvent.keyDown(input, { key: 'Escape' });
    expect(get(goToOpen)).toBe(false);
  });
});
