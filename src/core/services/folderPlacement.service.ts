import { Service, type Context } from 'cordis';

/**
 * A folder row from the canvas tree waiting to be placed on the canvas or into
 * the main workbench. The canvas tree and the React Flow workspace live in
 * different layers, so this small service keeps the armed target shared.
 */
export interface FolderPlacementTarget {
  /** Stable tree row key used to highlight the armed row. */
  key: string;
  title: string;
  sourcePath: string;
  /** Existing canvas item id when the row is already on canvas; null for lazy rows. */
  canvasItemId: string | null;
}

export class FolderPlacementService extends Service {
  private pending: FolderPlacementTarget | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(ctx: Context) {
    super(ctx, 'folderPlacement', true);
    // Placement belongs to the active project canvas. Switching workspaces must
    // never leave a copy cursor armed over another workspace.
    ctx.on('workspace:switched', () => this.cancel());
  }

  getPending = (): FolderPlacementTarget | null => this.pending;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  arm = (target: FolderPlacementTarget): void => {
    if (!target.sourcePath.trim()) return;
    this.pending = { ...target, sourcePath: target.sourcePath };
    this.notify();
  };

  cancel = (): void => {
    if (!this.pending) return;
    this.pending = null;
    this.notify();
  };

  /** Finish a successful placement; overlay listeners clear workbench previews themselves. */
  complete = (): void => {
    this.cancel();
  };

  private notify(): void {
    for (const listener of [...this.listeners]) {
      listener();
    }
  }
}

export function getFolderPlacementService(
  ctx: Context,
): FolderPlacementService | undefined {
  try {
    return ctx.get('folderPlacement') as FolderPlacementService | undefined;
  } catch {
    return undefined;
  }
}
