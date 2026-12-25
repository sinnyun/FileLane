import { useSyncExternalStore } from 'react';
import { FALLBACK_WORKSPACE_ID, type WorkspaceComponentProps } from '../services/workspace.service';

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
        <h2 className="fl-fallback-title">Fallback Spatial List</h2>
        <span className="fl-fallback-meta">
          {items.length} items · {state.relations.size} relations
        </span>
      </div>

      {items.length === 0 ? (
        <div className="fl-fallback-empty">
          {hasWorkspaceEngine ? (
            <>
              <strong>No items in workspace</strong>
              <span>
                Use <em>Add Folder</em> or <em>Add Node</em> in the toolbar, or open a{' '}
                <code>.filelane.json</code> workspace file to begin.
              </span>
            </>
          ) : (
            <>
              <strong>No workspace plugin active</strong>
              <span>
                Enable a workspace engine in <em>Plugins</em> or open a <code>.filelane.json</code>{' '}
                workspace file to begin.
              </span>
            </>
          )}
        </div>
      ) : (
        <div className="fl-fallback-grid">
          {items.map((item) => {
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
                  {item.title}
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
