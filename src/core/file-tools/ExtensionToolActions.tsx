import { useSyncExternalStore } from 'react';
import { PuzzleIcon } from '@shared/icons';
import type { FileBrowserItem } from '../file-browser';
import type { UIService, FileToolSlot } from '../services/ui.service';
import { toolSelection } from './fileExtensionActions';

const NO_TOOLS: FileToolSlot[] = [];

export function ExtensionToolActions({ ui, items, onClose, variant = 'menu', disabled }: {
  ui: UIService;
  items: readonly FileBrowserItem[];
  onClose?: () => void;
  variant?: 'menu' | 'buttons' | 'panel';
  disabled?: boolean;
}) {
  const tools = useSyncExternalStore(
    listener => ui.subscribe(listener),
    () => ui.getSnapshot().fileTools ?? NO_TOOLS,
  );
  const actions = tools.flatMap(tool => {
    // Existing native tool tabs already expose their native implementation.
    // The same registered action serves shared menus/details, without repeating
    // it in the extension group inside that native tool panel.
    if (variant === 'panel' && tool.selectionPolicy === 'native-local-files') return [];
    const targets = toolSelection(items, tool);
    return targets ? [{ tool, targets }] : [];
  });
  if (!actions.length) return null;
  const buttons = actions.map(({ tool, targets }) => {
    const conflict = actions.some(action => action.tool.id !== tool.id &&
      action.tool.label === tool.label && action.tool.extensionName === tool.extensionName);
    const source = conflict ? tool.extensionName + ' · ' + tool.id : tool.extensionName;
    return <button key={tool.id} type="button" role={variant === 'menu' ? 'menuitem' : undefined}
      data-extension-tool={tool.id} className={variant === 'menu' ? 'fl-cm-item' : undefined}
      title={tool.label + ' · ' + tool.extensionName + ' · ' + tool.id}
      disabled={disabled}
      aria-label={tool.label + '（' + source + '）'}
      onClick={() => {
        // A disabled/replaced contribution may still have a click queued from
        // the previous render. Never invoke a retired provider.
        if (disabled || !ui.getSnapshot().fileTools.includes(tool)) return;
        onClose?.();
        if (tool.selectionPolicy === 'native-local-files') tool.run(targets, items);
        else tool.run(targets);
      }}>
      <span className={variant === 'menu' ? 'fl-cm-item-main' : 'fl-extension-tool-main'}>
        <span className={variant === 'menu' ? 'fl-cm-icon-slot' : undefined}>{tool.icon ? <tool.icon size={14} /> : <PuzzleIcon size={14} aria-hidden="true" />}</span>
        <span className={variant === 'menu' ? 'fl-cm-label' : undefined}>{tool.label}</span>
      </span>
      <small className={variant === 'menu' ? 'fl-cm-hint' : 'fl-extension-tool-source'}>{source}</small>
    </button>;
  });
  if (variant === 'panel') return <div className="fl-tools-extensions" role="group" aria-label="扩展文件工具">
    <strong>功能扩展</strong>
    {buttons}
  </div>;
  return <>
    {variant === 'menu' && <div className="fl-cm-separator" role="separator" />}
    {buttons}
  </>;
}
