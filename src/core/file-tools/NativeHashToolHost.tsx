import { useEffect, useState } from 'react';
import { CheckIcon } from '@shared/icons';
import type { FrontendKernel } from '../kernel/kernel';
import type { FileBrowserItem } from '../file-browser/types';
import { ToolDialog } from './FileTools';
import { createPortal } from 'react-dom';

/** Expose the existing native hash algorithm/feedback from the same shared
 * file actions as independently installed tools. No additional hashing runner,
 * report store, native RPC, or duplicate tab inside the original tool dialog. */
export function NativeHashToolHost({ kernel }: { kernel: FrontendKernel }) {
  const [selection, setSelection] = useState<readonly FileBrowserItem[] | null>(null);
  const ui = kernel.ui;
  const native = kernel.bridge.isTauri() && /Win/i.test(navigator.platform);
  useEffect(() => {
    if (!native) return;
    return ui.registerFileTool({
      id: 'core:file-hash',
      label: '多算法文件校验',
      extensionName: 'FileLane 内置',
      extensions: [],
      selectionPolicy: 'native-local-files',
      icon: CheckIcon,
      run(_targets, items) {
        if (items?.length) setSelection(previous => previous ?? items.map(item => ({ ...item })));
      },
    });
  }, [native, ui]);

  if (!native || !selection) return null;
  return createPortal(
    <ToolDialog state={kernel.state} bridge={kernel.bridge} ui={ui}
      paths={selection.map(item => item.path)} items={selection}
      className="" initialOp="hash" onlyHash close={() => setSelection(null)} />,
    document.body,
  );
}
