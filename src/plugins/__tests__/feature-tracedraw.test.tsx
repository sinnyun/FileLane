import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FrontendKernel } from '@core/kernel';
import { IPC_COMMANDS } from '@shared/protocol';
import { featureTraceDrawPlugin } from '../feature-tracedraw';
import { TraceDrawSettingsPanel } from '../feature-tracedraw/components/TraceDrawSettingsPanel';

const kernels: FrontendKernel[] = [];

function createKernel(isTauri = true) {
  const kernel = new FrontendKernel();
  kernels.push(kernel);
  vi.spyOn(kernel.bridge, 'isTauri').mockReturnValue(isTauri);
  return kernel;
}

afterEach(async () => {
  cleanup();
  while (kernels.length > 0) {
    await kernels.pop()!.dispose();
  }
  vi.restoreAllMocks();
});

describe('feature-tracedraw plugin', () => {
  it('registers tracedraw service and settings section on desktop and cleans up on dispose', async () => {
    const kernel = createKernel(true);
    kernel.registerPlugin(featureTraceDrawPlugin);
    await kernel.enablePlugin(featureTraceDrawPlugin.manifest.id);

    expect(kernel.ctx.get('tracedraw')).toBeTruthy();
    expect(kernel.ui.getSnapshot().settings.some((s) => s.id === 'tracedraw-tool')).toBe(true);

    await kernel.disablePlugin(featureTraceDrawPlugin.manifest.id);

    expect(kernel.ui.getSnapshot().settings.some((s) => s.id === 'tracedraw-tool')).toBe(false);
    expect(kernel.ctx.get('tracedraw')).toBeUndefined();
  });

  it('loads tool status and tests MCP connectivity from the settings panel', async () => {
    const kernel = createKernel(true);
    kernel.registerPlugin(featureTraceDrawPlugin);
    await kernel.enablePlugin(featureTraceDrawPlugin.manifest.id);

    const invoke = vi.spyOn(kernel.bridge, 'invoke').mockImplementation(async (cmd) => {
      if (cmd === IPC_COMMANDS.TRACEDRAW_TOOLS) {
        return {
          tracedraw: {
            installed: true,
            source: 'managed',
            path: 'C:/FileLane/tools/tracedraw/tracedraw.exe',
            version: '0.48.2',
            managedPath: 'C:/FileLane/tools/tracedraw/tracedraw.exe',
            customPath: null,
            homepage: 'https://github.com/tracedraw/tracedraw/releases',
          },
          settings: {
            mirrorPrefix: '',
            customTracedrawPath: null,
          },
        };
      }
      if (cmd === IPC_COMMANDS.TRACEDRAW_PING) {
        return {
          ok: true,
          path: 'C:/FileLane/tools/tracedraw/tracedraw.exe',
          version: '0.48.2',
          protocolVersion: '2024-11-05',
          tools: [{ name: 'run_script', description: 'Run JS script' }],
        };
      }
      throw new Error(`Unexpected command: ${String(cmd)}`);
    });

    render(<TraceDrawSettingsPanel ctx={kernel.ctx} />);

    await waitFor(() => {
      expect(screen.getByText('已就绪')).toBeTruthy();
    });
    expect(screen.getByText(/v0\.48\.2/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '测试 MCP 连接' }));

    await waitFor(() => {
      expect(screen.getByText(/MCP 连接成功，共发现 1 个工具/)).toBeTruthy();
    });
    expect(screen.getByText('run_script')).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith(IPC_COMMANDS.TRACEDRAW_PING, {});
  });
});
