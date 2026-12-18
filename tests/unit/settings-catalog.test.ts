import { describe, it, expect } from 'vitest';
import { OPTIONS, SECTIONS, searchOptions } from '../../src/lib/settings-catalog';
import { SettingsSchema, DEFAULT_SETTINGS } from '../../src/lib/settings-schema';

describe('settings catalog', () => {
  it('every option has a unique control id and a known section', () => {
    const ids = OPTIONS.map((o) => o.id);
    expect(new Set(ids).size).toBe(ids.length);
    const sections = new Set(SECTIONS.map((s) => s.id));
    for (const o of OPTIONS) expect(sections.has(o.section)).toBe(true);
  });

  it('every option controls a real setting', () => {
    const keys = Object.keys(SettingsSchema.shape);
    for (const o of OPTIONS) {
      if (o.control.type === 'custom') continue;
      expect(keys, o.id).toContain(o.control.key);
    }
  });

  it('every user-facing setting has a card (except internal ones)', () => {
    const internal = new Set(['schemaVersion', 'minimapPopoutInFocusMode', 'onboardingCompleted', 'whatsNewSeen']);
    const covered = new Set(OPTIONS.flatMap((o) => (o.control.type === 'custom' ? [] : [o.control.key])));
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
      if (internal.has(key)) continue;
      expect(covered.has(key as never), `no card for ${key}`).toBe(true);
    }
  });

  it('copy is plain words: no "markdown", "sidecar" or "focus mode" in titles', () => {
    for (const o of OPTIONS) {
      expect(o.title).not.toMatch(/sidecar|focus mode|markdown/i);
      expect(o.description).not.toMatch(/sidecar|json|focus mode/i);
    }
  });

  it('search matches titles, descriptions and keywords, all words required', () => {
    expect(searchOptions('zoom').map((o) => o.id)).toEqual(['setting-zoom']);
    expect(searchOptions('reader mode').map((o) => o.id)).toContain('setting-open-focus');
    expect(searchOptions('pen colour').map((o) => o.id)).toEqual(['setting-ink-color']);
    expect(searchOptions('  ')).toHaveLength(OPTIONS.length);
    expect(searchOptions('nothing-matches-this')).toEqual([]);
  });

  it('mode-specific options show only in their mode', () => {
    const reopen = OPTIONS.find((o) => o.id === 'setting-reopen-tabs')!;
    const last = OPTIONS.find((o) => o.id === 'setting-open-last')!;
    expect(reopen.visible!({ ...DEFAULT_SETTINGS, openMode: 'tabs' })).toBe(true);
    expect(last.visible!({ ...DEFAULT_SETTINGS, openMode: 'tabs' })).toBe(false);
    expect(last.visible!({ ...DEFAULT_SETTINGS, openMode: 'replace' })).toBe(true);
  });
});

describe('the source-lines option', () => {
  it('is a switch under Reading', async () => {
    const { OPTIONS } = await import('../../src/lib/settings-catalog');
    const o = OPTIONS.find((x) => x.id === 'setting-source-lines');
    expect(o?.section).toBe('reading');
    expect(o?.control).toEqual({ type: 'switch', key: 'showSourceLines' });
  });
});

describe('the line numbers options', () => {
  it('default to around the cursor, on the left', () => {
    expect(DEFAULT_SETTINGS.editLineNumbers).toBe('cursor');
    expect(DEFAULT_SETTINGS.lineNumbersSide).toBe('left');
  });

  it('live under Reading', () => {
    for (const id of ['setting-edit-line-numbers', 'setting-line-numbers-side']) {
      expect(OPTIONS.find((o) => o.id === id)?.section).toBe('reading');
    }
  });

  it('are found by "gutter"', () => {
    const ids = searchOptions('gutter').map((o) => o.id);
    expect(ids).toContain('setting-edit-line-numbers');
    expect(ids).toContain('setting-line-numbers-side');
  });

  it('hide the side when line numbers are off', () => {
    const side = OPTIONS.find((o) => o.id === 'setting-line-numbers-side')!;
    expect(side.visible?.({ ...DEFAULT_SETTINGS, editLineNumbers: 'off' })).toBe(false);
    expect(side.visible?.(DEFAULT_SETTINGS)).toBe(true);
  });
});
