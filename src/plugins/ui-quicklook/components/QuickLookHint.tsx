import { shortcuts } from '@core/services/filePreferences';
import { useSyncExternalStore } from 'react';
import EyeIcon from 'kubai-icons-react/line/icons/eye';
import type { Context } from 'cordis';
import type { CanvasItem } from '@shared/domain';
import { getFirstSelectedItem } from '../logic/hotkey';

export interface QuickLookHintProps {
  hasSelection: boolean;
  onTrigger: () => void;
}

export function QuickLookHint({ hasSelection, onTrigger }: QuickLookHintProps) {
  shortcuts.preview.useValue();
  return (
    <button
      type="button"
      className="fl-btn fl-toolbar-btn fl-quicklook-btn"
      disabled={!hasSelection}
      title={'用系统 QuickLook 预览所选文件' + shortcuts.preview.getHint()}
      onClick={onTrigger}
    >
      <EyeIcon size={14} />
      预览
    </button>
  );
}

export interface QuickLookToolbarActionProps {
  ctx: Context;
  onOpen: (item: CanvasItem) => void;
}

export function QuickLookToolbarAction({ ctx, onOpen }: QuickLookToolbarActionProps) {
  const hasSelection = useSyncExternalStore(
    (onStoreChange) => ctx.canvasState.subscribe(onStoreChange),
    () => getFirstSelectedItem(ctx) !== null,
  );

  return (
    <QuickLookHint
      hasSelection={hasSelection}
      onTrigger={() => {
        const item = getFirstSelectedItem(ctx);
        if (item) {
          onOpen(item);
        }
      }}
    />
  );
}
