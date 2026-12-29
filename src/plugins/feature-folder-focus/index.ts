import { createElement } from 'react';
import type { FrontendPluginDefinition } from '@core/kernel/types';
import type { FolderPaneExtension } from '@shared/folderPane';
import { WorkingPane } from './components/WorkingPane';
import { folderFocusManifest } from './manifest';
import { getWorkingToggleSize, markWorkingFile, readWorkingFiles, resolveWorkingFiles, unmarkWorkingFile, workingPath } from './logic/workingFiles';

export const folderFocusPane: FolderPaneExtension = {
  prepare(metadata) {
    const workingFiles = readWorkingFiles(metadata.workingFiles);
    const open = metadata.workingOpen === true;
    const ids = new Set(workingFiles.filter(entry => !entry.path).map(entry => entry.id));
    const paths = new Set(workingFiles.map(entry => workingPath(entry.path)).filter(Boolean));
    return {
      open,
      hasImages: workingFiles.some(entry => entry.kind === 'image'),
      minWidth: 160,
      minHeight:open?220:100,
      placement:'top',
      emptyMessage:'文件均在焦点区',
      getPaneItems:(previews,resolve)=>open?resolveWorkingFiles(workingFiles,previews,resolve).items:[],
      filterMain: items => workingFiles.length ? items.filter(
        child => !ids.has(child.id) && !(child.sourcePath && paths.has(workingPath(child.sourcePath))),
      ) : items,
      render: props => createElement(WorkingPane, { ...props, workingFiles, workingOpen: open }),
    };
  },
  dropTarget(source, target, folderId, child) {
    const sourceFocus=source.closest('[data-working-folder]');
    const element=target?.closest<HTMLElement>('[data-working-folder]');
    const main=target?.closest<HTMLElement>('[data-folder-pane-main]');
    const file=child.kind!=='folder'&&child.kind!=='group'&&!child.metadata.diskMissing;
    if(sourceFocus&&main?.dataset.folderPaneMain===folderId){
      if(target?.closest('.fl-rf-folder-header,.fl-workbench-source,.fl-grid-selection,.fl-rf-folder-more,[data-wb-controls]'))
        return {element:main,allowed:false,hint:'拖到文件内容区返回原列表'};
      return {element:main,allowed:file,hint:'松开移出焦点区 · 不移动磁盘文件',action:'remove'};
    }
    if(!element)return null;
    if(sourceFocus&&element===sourceFocus)return {element,allowed:false,hint:'已在焦点区'};
    const allowed=element.dataset.workingFolder===folderId&&file;
    return {element,allowed,hint:allowed?'松开加入焦点区':'仅限本文件夹的文件'};
  },
  drop(folder, child, actions, action) {
    if(action==='remove'){const patch=unmarkWorkingFile(folder,child);if(patch)actions.updateItemMetadata(folder.id,patch);return;}
    const patch = markWorkingFile(folder, child);
    if (!patch) return;
    if (folder.metadata.workingOpen !== true) {
      const size=getWorkingToggleSize(folder.size,true);
      if(size.height!==folder.size.height)actions.resizeItem(folder.id,folder.position,size);
    }
    actions.updateItemMetadata(folder.id, patch);
  },
};

const plugin: FrontendPluginDefinition = {
  manifest: folderFocusManifest,
  inject: {},
  apply(ctx) {
    ctx.set('folderPane', folderFocusPane);
  },
};

export default plugin;
