import type { ComponentType } from 'react';
import { Service, type Context } from 'cordis';

export interface WorkspaceComponentProps {
  ctx: Context;
  /** Optional shared title-bar search mount; standalone workspaces may use their local input. */
  searchHost?: HTMLElement | null;
}

export interface WorkspaceEngineDef {
  id: string;
  label: string;
  /** Full-window workspaces are selected from the title bar, independently of the canvas engine. */
  standalone?: boolean;
  component: ComponentType<WorkspaceComponentProps>;
}

export type WorkspaceChangeListener = () => void;

export const FALLBACK_WORKSPACE_ID = 'fallback';

export class WorkspaceService extends Service {
  private readonly engines: Map<string, WorkspaceEngineDef> = new Map();
  private readonly listeners: Set<WorkspaceChangeListener> = new Set();
  private activeId: string = FALLBACK_WORKSPACE_ID;

  constructor(ctx: Context) {
    super(ctx, 'workspace', true);
  }

  registerWorkspace(id: string, def: WorkspaceEngineDef): () => void {
    this.engines.set(id, { ...def, id });
    if (
      !def.standalone &&
      this.activeId === FALLBACK_WORKSPACE_ID &&
      id !== FALLBACK_WORKSPACE_ID
    ) {
      this.activeId = id;
      this.ctx.emit('workspace:switched', { workspaceId: id });
    }
    this.notify();

    return () => {
      if (this.engines.get(id)?.component === def.component) {
        this.engines.delete(id);
        if (this.activeId === id) {
          this.activeId = this.engines.has(FALLBACK_WORKSPACE_ID)
            ? FALLBACK_WORKSPACE_ID
            : (this.listEngines().find((engine) => !engine.standalone)?.id ??
              FALLBACK_WORKSPACE_ID);
          this.ctx.emit('workspace:switched', { workspaceId: this.activeId });
        }
        this.notify();
      }
    };
  }

  switchTo(id: string): void {
    if (this.engines.get(id)?.standalone) return;
    const targetId = this.engines.has(id) ? id : FALLBACK_WORKSPACE_ID;
    if (this.activeId === targetId) {
      return;
    }
    this.activeId = targetId;
    this.ctx.emit('workspace:switched', { workspaceId: targetId });
    this.notify();
  }

  getActiveId(): string {
    return this.activeId;
  }

  getActiveEngine(): WorkspaceEngineDef | undefined {
    return this.engines.get(this.activeId) ?? this.engines.get(FALLBACK_WORKSPACE_ID);
  }

  listEngines(): WorkspaceEngineDef[] {
    return Array.from(this.engines.values());
  }

  subscribe(listener: WorkspaceChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}
