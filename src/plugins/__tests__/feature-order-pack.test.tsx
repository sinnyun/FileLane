import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FrontendKernel } from '@core/kernel';
import { IPC_COMMANDS } from '@shared/protocol';
import { featureOrderPackPlugin } from '../feature-order-pack';
import { OrderPackPanel } from '../feature-order-pack/components/OrderPackPanel';
import {
  appendUniquePaths,
  buildOrderRowsFromMaterials,
  createEmptyOrderRow,
  formatOrderFilenamePreview,
} from '../feature-order-pack/logic/orderModel';

const kernels: FrontendKernel[] = [];

function createKernel() {
  const kernel = new FrontendKernel();
  kernels.push(kernel);
  return kernel;
}

afterEach(async () => {
  cleanup();
  while (kernels.length > 0) {
    await kernels.pop()!.dispose();
  }
  vi.restoreAllMocks();
});

describe('feature-order-pack model', () => {
  it('appends unique paths, builds rows from materials, and formats renamed filenames', () => {
    expect(appendUniquePaths(['a.cdr'], ['a.cdr', 'b.cdr'])).toEqual(['a.cdr', 'b.cdr']);

    const rows = buildOrderRowsFromMaterials(
      [
        {
          name: '门头拱门',
          code: '01',
          isAuxiliary: false,
          subMaterials: [],
          fileCount: 2,
          hasDesign: true,
          hasProduction: true,
          hasOrder: false,
          delivered: false,
          needsReview: false,
          latestDesignRelPath: null,
          latestProductionRelPath: '04_制作文件/门头.cdr',
          latestOrderRelPath: null,
          fileRelPaths: [],
          branches: [],
        },
      ],
      'D:/Projects/Demo',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.productionFiles[0]).toContain('门头.cdr');

    const preview = formatOrderFilenamePreview(
      0,
      createEmptyOrderRow({ name: '门头拱门', widthMm: 3000, heightMm: 1200, quantity: 2, unit: '套' }),
    );
    expect(preview).toBe('01_门头拱门_3000x1200mm_2套');
  });
});

describe('feature-order-pack UI', () => {
  it('reads dimensions, attaches selected canvas files, exports MCP config, and packs order', async () => {
    const kernel = createKernel();
    kernel.registerPlugin(featureOrderPackPlugin);
    await kernel.enablePlugin(featureOrderPackPlugin.manifest.id);

    kernel.state.loadWorkspaceDocument({
      version: 1,
      name: 'Demo',
      rootPath: 'D:/Projects/Demo',
      viewport: {
        x: 0,
        y: 0,
        zoom: 1,
        width: 1200,
        height: 800,
        bounds: { minX: 0, minY: 0, maxX: 1200, maxY: 800 },
      },
      items: [
        {
          id: 'prod-1',
          kind: 'file',
          title: 'arch.cdr',
          sourcePath: 'D:/Projects/Demo/04_制作文件/arch.cdr',
          archiveSource: null,
          mimeType: null,
          position: { x: 0, y: 0 },
          size: { width: 100, height: 100 },
          rotation: 0,
          zIndex: 1,
          parentGroupId: null,
          displayUrl: null,
          loadedLod: 'lod0',
          metadata: {},
        },
      ],
      relations: [],
      savedAt: '2026-12-30T00:00:00.000Z',
    });
    kernel.state.setSelection(['prod-1'], false);

    const invoke = vi.spyOn(kernel.bridge, 'invoke').mockImplementation(async (cmd) => {
      if (cmd === IPC_COMMANDS.ORDER_INSPECT_FILE) {
        return {
          path: 'D:/Projects/Demo/04_制作文件/arch.cdr',
          ext: 'cdr',
          exists: true,
          widthMm: 3000,
          heightMm: 1200,
        };
      }
      if (cmd === IPC_COMMANDS.ORDER_MCP_CONFIG) {
        return {
          executablePath: 'C:/FileLane/tools/tracedraw/tracedraw.exe',
          headlessConfigJson: '{"mcpServers":{"tracedraw":{"command":"tracedraw.exe","args":["--mcp"]}}}',
          windowBridgeHint: '使用 --mcp-window 桥接',
        };
      }
      if (cmd === IPC_COMMANDS.ORDER_EXECUTE_PACK) {
        return {
          batchDir: 'D:/Projects/Demo/05_下单文件/下单包',
          manifestPath: 'D:/Projects/Demo/05_下单文件/下单包/下单清单.txt',
          zipPath: 'D:/Projects/Demo/05_下单文件/下单包.zip',
          copiedFiles: 1,
          warnings: [],
        };
      }
      throw new Error(`Unexpected command: ${String(cmd)}`);
    });

    kernel.ctx.get('orderPack')!.openPanel();
    render(<OrderPackPanel ctx={kernel.ctx} />);
    for (const label of ['读尺寸', '+ 制作文件(画布选中)', '+ 核对图(画布选中)']) {
      expect(screen.getByRole('button', {name: label}).querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    }

    fireEvent.click(screen.getByRole('button', { name: '+ 制作文件(画布选中)' }));
    await waitFor(() => {
      expect(screen.getByText('arch.cdr')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: '读尺寸' }));
    await waitFor(() => {
      expect((screen.getByLabelText('宽mm') as HTMLInputElement).value).toBe('3000');
      expect((screen.getByLabelText('高mm') as HTMLInputElement).value).toBe('1200');
    });

    fireEvent.click(screen.getByRole('button', { name: 'MCP 自动标注配置' }));
    await waitFor(() => {
      expect(screen.getByText(/mcpServers/)).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: '确认整理并下单' }));
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith(
        IPC_COMMANDS.ORDER_EXECUTE_PACK,
        expect.objectContaining({
          projectRoot: 'D:/Projects/Demo',
          createZip: true,
        }),
      );
      expect(screen.getByText(/已整理 1 个文件/)).toBeTruthy();
    });
  });
});
