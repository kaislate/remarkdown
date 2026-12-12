import { describe, it, expect, beforeEach } from 'vitest';
import { vaultFiles, resolveVaultAlias } from '../../src/stores/vault';

describe('resolveVaultAlias', () => {
  beforeEach(() => {
    vaultFiles.set([
      { path: 'C:\\v\\Project.md', rel: 'Project.md', name: 'Project', aliases: ['Proj', 'The Project'] },
      { path: '/v/Other.md', rel: 'Other.md', name: 'Other', aliases: [] },
    ]);
  });

  it('a wiki link to an alias names the note that declares it', () => {
    expect(resolveVaultAlias('C:\\v\\Proj.md')).toBe('C:\\v\\Project.md');
    // However it is spelled (case, folder): matched by name.
    expect(resolveVaultAlias('/somewhere/the project.md')).toBe('C:\\v\\Project.md');
  });

  it('a real file, or an unknown name, is left alone', () => {
    expect(resolveVaultAlias('/v/Other.md')).toBe('/v/Other.md');
    expect(resolveVaultAlias('C:\\v\\Nothing.md')).toBe('C:\\v\\Nothing.md');
  });

  it('an alias never hijacks a link to a file that exists', () => {
    vaultFiles.set([
      { path: '/v/spec.md', rel: 'spec.md', name: 'spec', aliases: [] },
      { path: '/v/Design.md', rel: 'Design.md', name: 'Design', aliases: ['spec'] },
    ]);
    expect(resolveVaultAlias('/v/spec.md')).toBe('/v/spec.md');
  });

  it('a name two notes claim is left alone; the one in the same folder wins', () => {
    vaultFiles.set([
      { path: '/v/A.md', rel: 'A.md', name: 'A', aliases: ['shared'] },
      { path: '/v/B.md', rel: 'B.md', name: 'B', aliases: ['shared'] },
    ]);
    expect(resolveVaultAlias('/v/shared.md')).toBe('/v/shared.md');
    vaultFiles.set([
      { path: '/v/sub/A.md', rel: 'sub/A.md', name: 'A', aliases: ['x'] },
      { path: '/elsewhere/B.md', rel: 'B.md', name: 'B', aliases: ['x'] },
    ]);
    expect(resolveVaultAlias('/v/sub/x.md')).toBe('/v/sub/A.md');
  });
});
