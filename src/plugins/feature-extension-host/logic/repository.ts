import type { Context } from 'cordis';
import type { ExtensionCatalog, ExtensionCatalogEntry, ExtensionRecord } from '@shared/extensionHost';
import { IPC_COMMANDS } from '@shared/protocol';

export interface RepositorySnapshot {
  catalog: ExtensionCatalog | null;
  loading: boolean;
  error: string | null;
}

function versionParts(value: string) {
  if (!/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(value)) return null;
  const parts = value.split('.').map(Number);
  return parts.every(part => part <= 0xffffffff) ? parts : null;
}

/** Mirrors the host's validated three-u32 release tuple (not a lexical version compare). */
export function releaseState(entry: ExtensionCatalogEntry, installed?: ExtensionRecord) {
  const release = versionParts(entry.version);
  if (entry.platform !== 'windows-x86_64' || !release) return 'incompatible';
  if (!installed) return 'available';
  const local = versionParts(installed.manifest.version);
  if (!local) return 'incompatible';
  for (let i = 0; i < 3; i++) {
    if (release[i] > local[i]) return 'update';
    if (release[i] < local[i]) return 'ahead';
  }
  return 'current';
}

export function sameRelease(a: ExtensionCatalogEntry, b: ExtensionCatalogEntry) {
  return a.id === b.id && a.version === b.version && a.sha256 === b.sha256;
}

/** Catalog reads never block local management; persistence/TTL and source trust belong to Rust. */
export class ExtensionRepository {
  private readonly ctx: Context;
  private state: RepositorySnapshot = { catalog: null, loading: false, error: null };
  private disposed = false;
  private listeners = new Set<() => void>();
  constructor(ctx: Context) { this.ctx = ctx; }

  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private update(patch: Partial<RepositorySnapshot>) {
    if (this.disposed) return;
    this.state = { ...this.state, ...patch };
    for (const notify of this.listeners) notify();
  }
  refresh = async (force = false) => {
    if (this.disposed || this.state.loading) return;
    this.update({ loading: true });
    try {
      const catalog = await this.ctx.bridge.invoke(IPC_COMMANDS.EXTENSION_HOST_CATALOG, { force });
      this.update({ catalog, error: null });
    } catch (error) {
      this.update({ error: error instanceof Error ? error.message : String(error) });
    } finally { this.update({ loading: false }); }
  };
  canInstall(entry: ExtensionCatalogEntry, local?: ExtensionRecord) {
    const { catalog, loading, error } = this.state;
    const state = releaseState(entry, local);
    return !this.disposed && !loading && !error && !!catalog && !catalog.stale &&
      (state === 'available' || state === 'update') && catalog.extensions.some(item => sameRelease(entry, item));
  }
  dispose() { this.disposed = true; this.listeners.clear(); }
}
