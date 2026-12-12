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
});
