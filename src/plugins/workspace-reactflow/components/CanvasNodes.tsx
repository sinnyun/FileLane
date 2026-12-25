import { memo, useMemo, type CSSProperties, type MouseEvent } from 'react';
import { Handle, NodeToolbar, Position, type NodeProps } from '@xyflow/react';
import type { LODLevel } from '@shared/domain';
import {
  DEFAULT_PORT_COLOR,
  getPortColor,
  INPUT_PORT_TOOLTIP,
  OUTPUT_PORT_TOOLTIP,
} from '../logic/edgeMeta';
import type { SchemaCardLayout } from '../logic/schemaCards';
import { useWorkspaceActions } from '../types/workspaceActions';
import type { CanvasFlowNode } from '../types';
import {
  DatabaseSchemaNode,
  DatabaseSchemaNodeBody,
  DatabaseSchemaNodeHeader,
  DatabaseSchemaTableCell,
  DatabaseSchemaTableRow,
} from './rf-ui/database-schema-node';
import { LabeledHandle } from './rf-ui/labeled-handle';

function formatLodBadge(lod: LODLevel): string {
  switch (lod) {
    case 'lod0':
      return 'LOD0';
    case 'lod1':
      return 'LOD1';
    case 'lod2':
      return 'LOD2';
    case 'original':
      return 'ORG';
  }
}

function getKindLabel(kind: CanvasFlowNode['data']['item']['kind']): string {
  switch (kind) {
    case 'folder':
      return 'DIR';
    case 'archive':
      return 'ZIP';
    case 'group':
      return 'GRP';
    case 'note':
      return 'NOTE';
    case 'image':
      return 'IMG';
    case 'file':
      return 'FILE';
  }
}

function stop(event: MouseEvent<HTMLButtonElement>): void {
  event.stopPropagation();
}

function SchemaCardView({
  schema,
  selected,
}: {
  schema: SchemaCardLayout;
  selected: boolean;
}) {
  return (
    <DatabaseSchemaNode
      selected={selected}
      className="fl-rf-schema border-0 bg-transparent shadow-none"
      data-schema-card="true"
    >
      <DatabaseSchemaNodeHeader
        className="fl-rf-schema-header"
        style={{ height: schema.headerHeight }}
      >
        <span className="fl-rf-kind-pill fl-rf-kind-pill--schema">{schema.kindLabel}</span>
        <span className="fl-rf-schema-title truncate" title={schema.title}>
          {schema.title}
        </span>
      </DatabaseSchemaNodeHeader>
      <DatabaseSchemaNodeBody className="fl-rf-schema-rows">
        {schema.rows.map((row) => {
          const targetPort = row.ports.find((port) => port.kind === 'target');
          const sourcePort = row.ports.find((port) => port.kind === 'source');
          return (
            <DatabaseSchemaTableRow
              key={row.id}
              className="fl-rf-schema-row"
              style={{ height: row.height }}
              data-schema-row={row.id}
            >
              <DatabaseSchemaTableCell className="pr-1">
                {targetPort ? (
                  <LabeledHandle
                    id={targetPort.id}
                    type="target"
                    position={Position.Left}
                    title={row.label}
                    handleTitle={`${targetPort.label} (${targetPort.dataType})`}
                    className="-ml-1"
                    handleClassName="fl-rf-handle fl-rf-handle--schema fl-rf-handle--in !h-2 !w-2"
                    labelClassName="fl-rf-schema-row-label pl-1.5 pr-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground"
                    handleStyle={{ background: targetPort.color, borderColor: 'var(--card)' }}
                    handleDataPort={targetPort.id}
                    handleDataPortColor={targetPort.color}
                    handleDataPortType={targetPort.dataType}
                  />
                ) : (
                  <span
                    className="fl-rf-schema-row-label inline-block pl-2.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground"
                    title={row.label}
                  >
                    {row.label}
                  </span>
                )}
              </DatabaseSchemaTableCell>
              <DatabaseSchemaTableCell className="text-right">
                {sourcePort ? (
                  <LabeledHandle
                    id={sourcePort.id}
                    type="source"
                    position={Position.Right}
                    title={row.value}
                    handleTitle={`${sourcePort.label} (${sourcePort.dataType})`}
                    className="-mr-1 justify-end"
                    handleClassName="fl-rf-handle fl-rf-handle--schema fl-rf-handle--out !h-2 !w-2"
                    labelClassName="fl-rf-schema-row-value max-w-[110px] truncate pl-1 pr-1.5 text-[10px] text-foreground"
                    handleStyle={{ background: sourcePort.color, borderColor: 'var(--card)' }}
                    handleDataPort={sourcePort.id}
                    handleDataPortColor={sourcePort.color}
                    handleDataPortType={sourcePort.dataType}
                  />
                ) : (
                  <span
                    className="fl-rf-schema-row-value inline-block max-w-[120px] truncate pr-2.5 text-[10px] text-foreground"
                    title={row.value}
                  >
                    {row.value}
                  </span>
                )}
              </DatabaseSchemaTableCell>
            </DatabaseSchemaTableRow>
          );
        })}
      </DatabaseSchemaNodeBody>
    </DatabaseSchemaNode>
  );
}

export const CanvasItemNode = memo(function CanvasItemNode({
  data,
  selected,
}: NodeProps<CanvasFlowNode>) {
  const {
    item,
    onExpandArchive,
    childCount,
    collapsedHiddenCount,
    collapsed,
    lineageRole,
    schema,
  } = data;
  const actions = useWorkspaceActions();
  const archivePath = item.sourcePath ?? item.archiveSource?.archivePath ?? '';
  const portColor = getPortColor(item.kind) ?? DEFAULT_PORT_COLOR;
  const isGroupLike = item.kind === 'group' || item.kind === 'folder';
  const isCollapsed = collapsed === true;

  const handleExpandClick = (event: MouseEvent<HTMLButtonElement>): void => {
    event.stopPropagation();
    if (archivePath) {
      onExpandArchive(item.id, archivePath);
    }
  };

  const handleDuplicateClick = (event: MouseEvent<HTMLButtonElement>): void => {
    stop(event);
    actions.duplicateItems([item.id]);
  };

  const handleDeleteClick = (event: MouseEvent<HTMLButtonElement>): void => {
    stop(event);
    actions.removeItems([item.id]);
  };

  const handleToolbarExpandClick = (event: MouseEvent<HTMLButtonElement>): void => {
    event.stopPropagation();
    if (archivePath) {
      actions.expandArchive(item.id, archivePath);
    }
  };

  const handleToggleCollapseClick = (event: MouseEvent<HTMLButtonElement>): void => {
    stop(event);
    actions.toggleCollapse(item.id);
  };

  const defaultInStyle = useMemo<CSSProperties>(
    () => ({
      background: schema?.defaultInput?.color ?? portColor,
      borderColor: 'var(--card)',
      ...(schema?.defaultInput ? { top: schema.defaultInput.top } : {}),
    }),
    [portColor, schema],
  );

  const defaultOutStyle = useMemo<CSSProperties>(
    () => ({
      background: schema?.defaultOutput?.color ?? portColor,
      borderColor: 'var(--card)',
      ...(schema?.defaultOutput ? { top: schema.defaultOutput.top } : {}),
    }),
    [portColor, schema],
  );

  const classNames = [
    'fl-rf-node',
    `fl-rf-node--${item.kind}`,
    selected ? 'fl-rf-node--selected' : '',
    schema ? 'fl-rf-node--schema' : '',
    isCollapsed ? 'fl-rf-node--collapsed' : '',
    lineageRole ? `fl-rf-node--lineage-${lineageRole}` : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <>
      <NodeToolbar
        nodeId={item.id}
        isVisible={selected}
        position={Position.Top}
        offset={8}
        className="fl-rf-node-toolbar nodrag nopan"
      >
        {item.kind === 'archive' ? (
          <button
            type="button"
            className="fl-rf-toolbar-btn fl-rf-toolbar-btn--expand"
            title="Expand archive"
            disabled={!archivePath}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={handleToolbarExpandClick}
          >
            Expand
          </button>
        ) : null}
        {isGroupLike ? (
          <button
            type="button"
            className="fl-rf-toolbar-btn fl-rf-toolbar-btn--collapse"
            title={isCollapsed ? 'Expand container' : 'Collapse container'}
            aria-label={isCollapsed ? `Expand ${item.title}` : `Collapse ${item.title}`}
            data-collapsed={isCollapsed ? 'true' : 'false'}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={handleToggleCollapseClick}
          >
            {isCollapsed ? 'Expand' : 'Collapse'}
          </button>
        ) : null}
        <button
          type="button"
          className="fl-rf-toolbar-btn"
          title="Duplicate"
          aria-label={`Duplicate ${item.title}`}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={handleDuplicateClick}
        >
          Duplicate
        </button>
        <button
          type="button"
          className="fl-rf-toolbar-btn fl-rf-toolbar-btn--danger"
          title="Delete"
          aria-label={`Delete ${item.title}`}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={handleDeleteClick}
        >
          Delete
        </button>
      </NodeToolbar>

      <div className={classNames} data-item-id={item.id} data-item-kind={item.kind}>
        <Handle
          id="in"
          className="fl-rf-handle fl-rf-handle--in"
          type="target"
          position={Position.Left}
          title={INPUT_PORT_TOOLTIP}
          data-port="in"
          data-port-color={schema?.defaultInput?.color ?? portColor}
          style={defaultInStyle}
        />

        {schema ? (
          <SchemaCardView schema={schema} selected={Boolean(selected)} />
        ) : item.kind === 'image' ? (
          <div className="fl-rf-image-body">
            <div className="fl-rf-image-frame">
              {item.displayUrl ? (
                <img
                  className="fl-rf-image-thumb"
                  src={item.displayUrl}
                  alt={item.title}
                  loading="lazy"
                  draggable={false}
                />
              ) : (
                <div className="fl-rf-image-placeholder">
                  <span>IMG</span>
                </div>
              )}
              <span className={`fl-rf-lod-badge fl-rf-lod-badge--${item.loadedLod}`}>
                {formatLodBadge(item.loadedLod)}
              </span>
            </div>
            <div className="fl-rf-caption" title={item.title}>
              {item.title}
            </div>
          </div>
        ) : item.kind === 'archive' ? (
          <div className="fl-rf-card-body">
            <div className="fl-rf-card-header">
              <span className="fl-rf-kind-pill fl-rf-kind-pill--archive">
                {getKindLabel(item.kind)}
              </span>
              <span className="fl-rf-card-title" title={item.title}>
                {item.title}
              </span>
            </div>
            <button
              type="button"
              className="fl-rf-expand-btn"
              onClick={handleExpandClick}
              disabled={!archivePath}
            >
              Expand Archive
            </button>
          </div>
        ) : (
          <div className="fl-rf-card-body">
            <div className="fl-rf-card-header">
              <span className={`fl-rf-kind-pill fl-rf-kind-pill--${item.kind}`}>
                {getKindLabel(item.kind)}
              </span>
              <span className="fl-rf-card-title" title={item.title}>
                {item.title}
              </span>
              {isGroupLike && childCount !== undefined ? (
                <span
                  className="fl-rf-child-count"
                  title={`${childCount} child item${childCount === 1 ? '' : 's'}`}
                >
                  {childCount}
                </span>
              ) : null}
            </div>
            {item.sourcePath ? (
              <div className="fl-rf-card-meta" title={item.sourcePath}>
                {item.sourcePath}
              </div>
            ) : null}
            {isCollapsed && collapsedHiddenCount !== undefined ? (
              <span className="fl-rf-collapsed-badge" title="Hidden descendants">
                {collapsedHiddenCount} hidden
              </span>
            ) : null}
          </div>
        )}

        <Handle
          id="out"
          className="fl-rf-handle fl-rf-handle--out"
          type="source"
          position={Position.Right}
          title={OUTPUT_PORT_TOOLTIP}
          data-port="out"
          data-port-color={schema?.defaultOutput?.color ?? portColor}
          style={defaultOutStyle}
        />
      </div>
    </>
  );
});
