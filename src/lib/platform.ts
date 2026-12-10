import { desktopEnv } from './tauri-api';

export type OS = 'windows' | 'macos' | 'linux';

// null until initPlatform (or a test) settles it; getters guess from the
// user agent in the meantime.
let probed: { os: OS; tiling: boolean } | null = null;

export function osFromUserAgent(ua: string): OS {
  if (/Macintosh|Mac OS X/i.test(ua)) return 'macos';
  if (/Linux|X11/i.test(ua)) return 'linux';
  return 'windows';
}

function currentUA(): string {
  return typeof navigator === 'undefined' ? '' : navigator.userAgent;
}

export function platform(): OS {
  return probed?.os ?? osFromUserAgent(currentUA());
}

export function isMac(): boolean {
  return platform() === 'macos';
}

export function isTilingDesktop(): boolean {
  return probed?.tiling ?? false;
}

function markBody(): void {
  document.body.classList.add(`platform-${platform()}`);
  if (isTilingDesktop()) document.body.classList.add('tiling-desktop');
}

// The backend puts its answer in the window before the page runs
// (desktop_env::init_script in Rust), so startup needs no IPC round trip.
function injectedEnv(): { os: OS; tiling: boolean } | null {
  if (typeof window === 'undefined') return null;
  const v = (window as unknown as { __RMD_ENV__?: { os?: unknown; tiling?: unknown } }).__RMD_ENV__;
  if (v?.os !== 'windows' && v?.os !== 'macos' && v?.os !== 'linux') return null;
  return { os: v.os, tiling: v.tiling === true };
}

// Settle the platform once at startup, before anything mounts, so the first
// paint already has the right shortcuts and chrome. The injected answer comes
// first; the user agent is the fallback when there is no backend to ask.
export async function initPlatform(): Promise<void> {
  const injected = injectedEnv();
  if (injected) {
    probed = injected;
  } else {
    try {
      probed = await desktopEnv();
    } catch {
      probed = { os: osFromUserAgent(currentUA()), tiling: false };
    }
  }
  markBody();
}

export function setPlatformForTests(os: OS, tiling = false): void {
  probed = { os, tiling };
}
