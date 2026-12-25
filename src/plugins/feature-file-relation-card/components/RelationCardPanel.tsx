import { useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import {
  buildRelationCardModel,
  PORT_TYPE_COLORS,
  PORT_TYPE_LABELS,
  summarizeRelations,
} from '../logic/schema';

export interface RelationCardPanelProps {
  ctx: Context;
}

/**
 * Sidebar inspector rendering the selected file as a schema-style card with
 * its field-level ports and the relations attached to them.
 */
export function RelationCardPanel({ ctx }: RelationCardPanelProps) {
  const state = useSyncExternalStore(
    (onStoreChange) => ctx.canvasState.subscribe(onStoreChange),
    () => ctx.canvasState.getState(),
  );

  const selectedIds = Array.from(state.selection).filter((id) => state.items.has(id));
  if (selectedIds.length === 0) {
    return (
      <div
        className="fl-relation-card-panel text-[11px] text-muted-foreground"
        data-testid="relation-card-panel-empty"
      >
        <span>Select a file to inspect its schema ports.</span>
      </div>
    );
  }

  const firstId = selectedIds[0];
  const item = firstId ? state.items.get(firstId) : undefined;
  if (!item) {
    return null;
  }

  const model = buildRelationCardModel(item);
  const summary = summarizeRelations(item.id, state.relations);

  return (
    <div
      className="fl-relation-card-panel flex flex-col gap-2 text-xs text-foreground"
      data-testid="relation-card-panel"
    >
      <div className="fl-relation-card-header flex items-center gap-1.5">
        <span className="fl-relation-card-kind rounded bg-primary/15 px-1.5 py-0.5 text-[10px] font-bold text-primary">
          {model.kindLabel}
        </span>
        <span className="fl-relation-card-title truncate font-semibold" title={item.title}>
          {model.title}
        </span>
      </div>
      <div
        className="fl-relation-card-subtitle truncate font-mono text-[11px] text-muted-foreground"
        title={model.subtitle}
      >
        {model.subtitle}
      </div>
      <div className="fl-relation-card-ports grid grid-cols-2 gap-2 rounded-md border border-border bg-popover/60 p-2">
        <div className="fl-relation-card-port-group flex flex-col gap-1">
          <span className="fl-relation-card-port-heading text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            Inputs
          </span>
          {model.inputPorts.map((port) => (
            <span
              key={port.id}
              className="fl-relation-card-port inline-flex items-center gap-1.5 text-[11px]"
              title={`${PORT_TYPE_LABELS[port.dataType]} (${port.id})`}
            >
              <i
                className="inline-block h-2 w-2 rounded-full"
                style={{ background: PORT_TYPE_COLORS[port.dataType] }}
              />
              {port.label}
            </span>
          ))}
        </div>
        <div className="fl-relation-card-port-group flex flex-col gap-1">
          <span className="fl-relation-card-port-heading text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            Outputs
          </span>
          {model.outputPorts.map((port) => (
            <span
              key={port.id}
              className="fl-relation-card-port inline-flex items-center gap-1.5 text-[11px]"
              title={`${PORT_TYPE_LABELS[port.dataType]} (${port.id})`}
            >
              <i
                className="inline-block h-2 w-2 rounded-full"
                style={{ background: PORT_TYPE_COLORS[port.dataType] }}
              />
              {port.label}
            </span>
          ))}
        </div>
      </div>
      <div className="fl-relation-card-rows flex flex-col divide-y divide-border/60 rounded-md border border-border bg-card">
        {model.rows.map((row) => (
          <div
            key={row.id}
            className="fl-relation-card-row flex items-center justify-between gap-2 px-2 py-1 text-[11px]"
          >
            <span className="fl-relation-card-row-label font-medium text-muted-foreground">
              {row.label}
            </span>
            <span className="fl-relation-card-row-value truncate text-foreground" title={row.value}>
              {row.value}
            </span>
          </div>
        ))}
        {model.rows.length === 0 && (
          <span className="px-2 py-1.5 text-[11px] text-muted-foreground">
            No structured fields.
          </span>
        )}
      </div>
      <div className="fl-relation-card-summary font-mono text-[11px] text-muted-foreground">
        Inbound {summary.inbound} · Outbound {summary.outbound}
        {summary.kinds.length > 0 ? ` · ${summary.kinds.join(', ')}` : ''}
      </div>
    </div>
  );
}
