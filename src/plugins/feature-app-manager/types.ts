import type { ManagedAppsRequest, ManagedAppsSnapshot, TraceDrawPingResponse } from '@shared/protocol';

export interface AppManagerClientService {
  manage(request: ManagedAppsRequest): Promise<ManagedAppsSnapshot>;
  getStatus(): Promise<ManagedAppsSnapshot>;
  pingTraceDraw(): Promise<TraceDrawPingResponse>;
  getActiveLibraryMounts(): Promise<string[]>;
  unmountLibraryArchive(mountPath: string): Promise<void>;
}

declare module 'cordis' {
  interface Context {
    apps?: AppManagerClientService;
  }
}
