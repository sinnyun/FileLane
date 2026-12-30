import type { Context } from 'cordis';
import {
  IPC_COMMANDS,
  type ManagedAppsRequest,
  type ManagedAppsSnapshot,
  type TraceDrawPingResponse,
} from '@shared/protocol';
import type { AppManagerClientService } from '../types';

export function createAppManagerClientService(ctx: Context): AppManagerClientService {
  let open = false;
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  return {
    manage(request: ManagedAppsRequest): Promise<ManagedAppsSnapshot> {
      return ctx.bridge.invoke(IPC_COMMANDS.APPS_MANAGE, request) as Promise<ManagedAppsSnapshot>;
    },
    getStatus(): Promise<ManagedAppsSnapshot> {
      return ctx.bridge.invoke(IPC_COMMANDS.APPS_MANAGE, {
        action: 'status',
      }) as Promise<ManagedAppsSnapshot>;
    },
    pingTraceDraw(): Promise<TraceDrawPingResponse> {
      return ctx.bridge.invoke(IPC_COMMANDS.TRACEDRAW_PING, {}) as Promise<TraceDrawPingResponse>;
    },
    async getActiveLibraryMounts(): Promise<string[]> {
      try {
        const snap = (await ctx.bridge.invoke(IPC_COMMANDS.LIBRARY_TOOLS, {
          action: 'status',
        })) as { activeMounts?: string[] };
        return Array.isArray(snap?.activeMounts) ? snap.activeMounts : [];
      } catch {
        return [];
      }
    },
    async unmountLibraryArchive(mountPath: string): Promise<void> {
      await ctx.bridge.invoke(IPC_COMMANDS.LIBRARY_ARCHIVE, {
        action: 'unmount',
        path: mountPath,
      });
    },
    isOpen: () => open,
    openPanel: () => {
      if (open) return;
      open = true;
      notify();
    },
    closePanel: () => {
      if (!open) return;
      open = false;
      notify();
    },
    togglePanel: () => {
      open = !open;
      notify();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
