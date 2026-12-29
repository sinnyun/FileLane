import { FolderOpenIcon } from '@shared/icons';
import type { CanvasItem } from '@shared/domain';
import { useWorkspaceActions } from '../../types/workspaceActions';

export function FolderBrowserToolbarAction({item,selected}:{
  item:CanvasItem;selected?:boolean;
}) {
  const actions=useWorkspaceActions();
  if(!selected||!actions.canOpenFolderInBrowser?.(item.id))return null;
  return <button type="button" className="fl-rf-toolbar-btn" data-testid="open-folder-in-browser"
    aria-label="在浏览中查看" title="打开浏览工作空间，在新标签中查看此文件夹"
    onMouseDown={e=>e.stopPropagation()} onClick={e=>{e.stopPropagation();actions.openFolderInBrowser?.(item.id);}}>
    <FolderOpenIcon size={11} aria-hidden="true" />在浏览中查看
  </button>;
}
