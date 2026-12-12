import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { get } from 'svelte/store';
import { settings, resetSettings, updateSettings, installSystemTheme } from '../../src/stores/settings';

// jsdom has no matchMedia: a fake one whose answer can change, with the
// listeners a real one would call.
let listeners: Array<() => void> = [];
let light = false;
const media = {
  get matches() {
    return light;
  },
  addEventListener: (_: string, cb: () => void) => listeners.push(cb),
  removeEventListener: (_: string, cb: () => void) => {
    listeners = listeners.filter((l) => l !== cb);
  },
};
const flip = (to: boolean) => {
  light = to;
  listeners.forEach((l) => l());
};

beforeEach(() => {
  resetSettings();
  listeners = [];
  light = false;
  vi.stubGlobal('matchMedia', vi.fn(() => media));
});
afterEach(() => vi.unstubAllGlobals());

describe('installSystemTheme', () => {
  it('follows the system only while the setting is on', () => {
    light = true;
    const dispose = installSystemTheme();
    // Not following yet: the user's own choice stands.
    expect(get(settings).theme).toBe('dark');
    updateSettings({ followSystemTheme: true });
    expect(get(settings).theme).toBe('light');
    // The system changes, and so does the app.
    flip(false);
    expect(get(settings).theme).toBe('dark');
    // Turned off: the last choice stays, whatever the system does next.
    updateSettings({ followSystemTheme: false });
    flip(true);
    expect(get(settings).theme).toBe('dark');
    dispose();
  });

  it('stops listening once disposed', () => {
    light = true;
    const dispose = installSystemTheme();
    updateSettings({ followSystemTheme: true });
    expect(get(settings).theme).toBe('light');
    dispose();
    light = false;
    listeners.forEach((l) => l());
    expect(get(settings).theme).toBe('light');
  });
});
