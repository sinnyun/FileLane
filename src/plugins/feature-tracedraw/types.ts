import type {
  TraceDrawInspectResult,
  TraceDrawPingResponse,
  TraceDrawToolsRequest,
  TraceDrawToolsSnapshot,
} from '@shared/protocol';

export interface TraceDrawClientService {
  getStatus(): Promise<TraceDrawToolsSnapshot>;
  manageTool(request: TraceDrawToolsRequest): Promise<TraceDrawToolsSnapshot>;
  pingMcp(): Promise<TraceDrawPingResponse>;
  inspectFile(path: string): Promise<TraceDrawInspectResult>;
  runScript(input: {
    path?: string | null;
    script?: string;
    templateId?: string;
    params?: Record<string, unknown>;
  }): Promise<unknown>;
  exportFile(input: {
    path: string;
    outputPath: string;
    format?: string;
    pageIndex?: number;
    dpi?: number;
  }): Promise<unknown>;
}

declare module 'cordis' {
  interface Context {
    tracedraw?: TraceDrawClientService;
  }
}
