import { LayoutDashboardIcon, FolderInputIcon } from '@shared/icons';
import { createElement } from 'react';
import type { FrontendPluginDefinition } from '@core/kernel/types';
import { folderWorkbenchManifest } from './manifest';
import { createWorkbenchController } from './logic/controller';
import { WorkbenchLayer, WorkbenchToolbar } from './components/WorkbenchLayer';

const plugin:FrontendPluginDefinition={
  manifest:folderWorkbenchManifest,
  inject:['canvasState','ui','bridge'],
  apply(ctx) {
    const controller=createWorkbenchController(ctx);
    ctx.set('folderWorkbench',controller.service);
    ctx.effect(()=>{
      const unregisterToolbar=ctx.ui.registerToolbarAction({id:'folder-workbench',label:'工作台',icon:LayoutDashboardIcon,order:12,placement:'popover',
        render:()=>createElement(WorkbenchToolbar,{controller})});
      const unregisterOverlay=ctx.ui.registerCanvasOverlay({id:'folder-workbench',space:'world',order:20,
        component:props=>createElement(WorkbenchLayer,{...props,controller})});
      const unregisterCancel=ctx.ui.registerCommand({id:'folder-workbench-cancel',label:'取消主容器拖动',
        matches:event=>event.key==='Escape'&&controller.hasGesture(),execute:controller.service.cancelDrag});
      const unregisterMenu=ctx.ui.registerContextMenuItem({id:'folder-workbench-add',label:'加入主容器',icon:FolderInputIcon,order:33,
        group:'layout',scope:'node',when:({items})=>items.length===1&&items[0]?.kind==='folder'&&Boolean(items[0].sourcePath),
        onSelect:([id])=>{const item=id&&ctx.canvasState.getState().items.get(id);if(item)controller.service.add(item);}});
      return ()=>{unregisterCancel();unregisterMenu();unregisterOverlay();unregisterToolbar();controller.dispose();};
    });
  },
};
export default plugin;
