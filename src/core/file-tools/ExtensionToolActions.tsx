import { useSyncExternalStore } from 'react';
import { PuzzleIcon } from '@shared/icons';
import type { FileBrowserItem } from '../file-browser';
import type { UIService, FileToolSlot } from '../services/ui.service';
import { toolSelection } from './fileExtensionActions';

const NO_TOOLS: FileToolSlot[] = [];

export function ExtensionToolActions({ ui, items, onClose, variant = 'menu' }: {
  ui: UIService;
  items: readonly FileBrowserItem[];
  onClose?: () => void;
  variant?: 'menu' | 'buttons';
}) {
  const tools = useSyncExternalStore(
    listener => ui.subscribe(listener),
    () => ui.getSnapshot().fileTools ?? NO_TOOLS,
  );
  const actions = tools.flatMap(tool => {
    const targets = toolSelection(items, tool);
    return targets ? [{ tool, targets }] : [];
  });
  if (!actions.length) return null;
  return <>
    {variant === 'menu' && <div className="fl-cm-separator" role="separator" />}
    {actions.map(({ tool, targets }) => (
      <button key={tool.id} type="button" role={variant === 'menu' ? 'menuitem' : undefined}
        data-extension-tool={tool.id} className={variant === 'menu' ? 'fl-cm-item' : undefined}
        title={tool.extensionName + '：' + tool.label}
        aria-label={tool.label + '（' + tool.extensionName + '）'}
        onClick={() => { onClose?.(); tool.run(targets); }}>
        <span className={variant === 'menu' ? 'fl-cm-item-main' : undefined}>
          <span className={variant === 'menu' ? 'fl-cm-icon-slot' : undefined}><PuzzleIcon size={14} /></span>
          <span className={variant === 'menu' ? 'fl-cm-label' : undefined}>{tool.label}</span>
        </span>
        {variant === 'menu' && <span className="fl-cm-hint">扩展</span>}
      </button>
    ))}
  </>;
}
