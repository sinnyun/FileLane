import type { Context } from 'cordis';
import { IPC_COMMANDS } from '@shared/protocol';
import type { TraceDrawClientService } from '../types';

export function createTraceDrawClientService(ctx: Context): TraceDrawClientService {
  return {
    getStatus: () => ctx.bridge.invoke(IPC_COMMANDS.TRACEDRAW_TOOLS, { action: 'status' }),
    manageTool: (request) => ctx.bridge.invoke(IPC_COMMANDS.TRACEDRAW_TOOLS, request),
    pingMcp: () => ctx.bridge.invoke(IPC_COMMANDS.TRACEDRAW_PING, {}),
    inspectFile: (path) => ctx.bridge.invoke(IPC_COMMANDS.TRACEDRAW_INSPECT, { path }),
    runScript: (input) => ctx.bridge.invoke(IPC_COMMANDS.TRACEDRAW_RUN_SCRIPT, input),
    exportFile: (input) => ctx.bridge.invoke(IPC_COMMANDS.TRACEDRAW_EXPORT, input),
  };
}
