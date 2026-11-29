import { describe, it, expect } from 'vitest';
import { compareVersions, shouldShowWhatsNew, WHATS_NEW_VERSION, WHATS_NEW_PAGES } from '../../src/lib/whats-new';
import { DEFAULT_SETTINGS } from '../../src/lib/settings-schema';

describe('compareVersions', () => {
  it('orders versions part by part, as numbers', () => {
    expect(compareVersions('0.9.1', '0.9.1')).toBe(0);
    expect(compareVersions('0.9.0', '0.9.1')).toBeLessThan(0);
    expect(compareVersions('0.10.0', '0.9.9')).toBeGreaterThan(0);
    expect(compareVersions('1.0', '1.0.0')).toBe(0);
    expect(compareVersions('', '0.9.1')).toBeLessThan(0);
    expect(compareVersions('v0.9.2', '0.9.1')).toBeGreaterThan(0);
  });
});

describe('shouldShowWhatsNew', () => {
  const s = (over: Partial<typeof DEFAULT_SETTINGS>) => ({ ...DEFAULT_SETTINGS, ...over });

  it('shows once to people updating, who have been using remarkdown already', () => {
    expect(shouldShowWhatsNew(s({ onboardingCompleted: true, whatsNewSeen: '' }))).toBe(true);
    expect(shouldShowWhatsNew(s({ onboardingCompleted: true, whatsNewSeen: '0.8.0' }))).toBe(true);
  });

  it('not again once seen, nor after a later version', () => {
    expect(shouldShowWhatsNew(s({ onboardingCompleted: true, whatsNewSeen: WHATS_NEW_VERSION }))).toBe(false);
    expect(shouldShowWhatsNew(s({ onboardingCompleted: true, whatsNewSeen: '99.0.0' }))).toBe(false);
  });

  it('not on a fresh install: the first-run setup comes instead', () => {
    expect(shouldShowWhatsNew(s({ onboardingCompleted: false, whatsNewSeen: '' }))).toBe(false);
  });

  it('a fresh install has seen nothing yet', () => {
    expect(DEFAULT_SETTINGS.whatsNewSeen).toBe('');
  });
});

describe('the pages', () => {
  it('walk through each part of finding your place, each with a picture', () => {
    expect(WHATS_NEW_VERSION).toBe('0.9.1');
    expect(WHATS_NEW_PAGES.map((p) => p.id)).toEqual(['open-at-line', 'go-to', 'copy-spot', 'line-numbers']);
    for (const p of WHATS_NEW_PAGES) {
      expect(p.title.length).toBeGreaterThan(0);
      expect(p.body.length).toBeGreaterThan(0);
      expect(p.depiction.length).toBeGreaterThan(0);
    }
  });
});
