import { FileIcon, FileTextIcon, ImageIcon, ArchiveIcon, FolderIcon, LayersIcon } from '@shared/icons';
import type { CanvasItemKind } from '@shared/domain';
import { MiddleEllipsis } from '@shared/MiddleEllipsis';
import { useSyncExternalStore } from 'react';
import { FALLBACK_WORKSPACE_ID, type WorkspaceComponentProps } from '../services/workspace.service';

const ICONS: Record<CanvasItemKind, typeof FileIcon> = {file: FileIcon, image: ImageIcon, archive: ArchiveIcon, folder: FolderIcon, group: LayersIcon, note: FileTextIcon};

export function FallbackWorkspace({ ctx }: WorkspaceComponentProps) {
  const state = useSyncExternalStore(
    (listener) => ctx.canvasState.subscribe(listener),
    () => ctx.canvasState.getState(),
  );

  const items = Array.from(state.items.values());
  const hasWorkspaceEngine = ctx.workspace
    .listEngines()
    .some((engine) => engine.id !== FALLBACK_WORKSPACE_ID);

  return (
    <div className="fl-fallback" data-testid="fallback-workspace">
      <div className="fl-fallback-header">
        <h2 className="fl-fallback-title">备用空间列表</h2>
        <span className="fl-fallback-meta">
          {items.length} 个项目 · {state.relations.size} 条关系
        </span>
      </div>

      {items.length === 0 ? (
        <div className="fl-fallback-empty">
          {hasWorkspaceEngine ? (
            <>
              <strong>工作区暂无项目</strong>
              <span>
                点击工具栏的<em>新建文件夹</em>或<em>新建节点</em>，或打开{' '}
                <code>.filelane.json</code> 工作区文件开始使用。
              </span>
            </>
          ) : (
            <>
              <strong>未启用工作区插件</strong>
              <span>
                请在<em>插件</em>中启用工作区引擎，或打开 <code>.filelane.json</code>{' '}
                工作区文件开始使用。
              </span>
            </>
          )}
        </div>
      ) : (
        <div className="fl-fallback-grid">
          {items.map((item) => {
            const Icon = ICONS[item.kind];
            const selected = state.selection.has(item.id);
            return (
              <div
                key={item.id}
                role="button"
                tabIndex={0}
                className={
                  selected ? 'fl-fallback-card fl-fallback-card-selected' : 'fl-fallback-card'
                }
                onClick={(event) => {
                  ctx.emit('intent:select-items', {
                    ids: [item.id],
                    additive: event.shiftKey || event.metaKey || event.ctrlKey,
                  });
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    ctx.emit('intent:select-items', { ids: [item.id] });
                  }
                }}
              >
                <div className="fl-fallback-card-title" title={item.title}>
                  <Icon size={14} />
                  {item.sourcePath || item.archiveSource ? <MiddleEllipsis text={item.title}/> : item.title}
                </div>
                <div className="fl-fallback-card-sub">
                  {item.kind} · ({Math.round(item.position.x)}, {Math.round(item.position.y)})
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
