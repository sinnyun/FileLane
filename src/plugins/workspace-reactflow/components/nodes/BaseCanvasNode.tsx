import { MiddleEllipsis } from '@shared/MiddleEllipsis';
import { useMemo, type CSSProperties, type MouseEvent, type ReactNode } from 'react';
import { Handle, NodeToolbar, Position } from '@xyflow/react';
import ArchiveIcon from 'kubai-icons-react/line/icons/archive';
import FileIcon from 'kubai-icons-react/line/icons/file';
import FileTextIcon from 'kubai-icons-react/line/icons/file-text';
import FolderIcon from 'kubai-icons-react/line/icons/folder';
import ImageIcon from 'kubai-icons-react/line/icons/image';
import LockIcon from 'kubai-icons-react/line/icons/lock';
import LockOpenIcon from 'kubai-icons-react/line/icons/lock-open';
import type { CanvasItem } from '@shared/domain';
import {
  DEFAULT_PORT_COLOR,
  getPortColor,
  INPUT_PORT_TOOLTIP,
  OUTPUT_PORT_TOOLTIP,
} from '../../logic/edgeMeta';
import type { LineageNodeRole } from '../../logic/lineage';
import { useWorkspaceActions } from '../../types/workspaceActions';
import { getFormatBadge, isItemLocked, stopNodeEvent } from './helpers';
import { NodeFileProgress } from './FileProgress';

export interface BaseCanvasNodePortOverride {
  color?: string;
  top?: number;
}

export interface BaseCanvasNodeProps {
  /** Domain canvas item represented by this node. */
  item: CanvasItem;
  /** Whether the node is currently selected in React Flow. */
  selected?: boolean;
  /** Lineage highlight role (selected / source / target / dimmed). */
  lineageRole?: LineageNodeRole;
  /** Optional external filename/caption rendered above the node card. */
  floatingLabel?: string | null;
  /** Extra CSS classes appended to the root `.fl-rf-node` container. */
  className?: string;
  /** Inline CSS variables for appearance extensions on the root container. */
  style?: CSSProperties;
  /** Override color/offset for the default left (`in`) target handle. */
  inputPort?: BaseCanvasNodePortOverride;
  /** Override color/offset for the default right (`out`) source handle. */
  outputPort?: BaseCanvasNodePortOverride;
  /** Set to false to suppress the default `NodeToolbar` (e.g. custom overlay). */
  showToolbar?: boolean;
  /** Set to false to hide the Lattice top-right format badge (e.g. schema/dog-ear cards). */
  showFormatBadge?: boolean;
  /** Node-specific toolbar actions injected before built-in Duplicate / Delete. */
  toolbarActions?: ReactNode;
  /** Optional resize control rendered inside `.fl-rf-node` so it moves in lockstep. */
  resizer?: ReactNode;
  /** Main body content provided by each specialized node extension. */
  children: ReactNode;
}

/** Shared icon resolver used across node headers and folder preview tiles. */
export function NodeKindIcon({ kind, size = 14 }: { kind: CanvasItem['kind']; size?: number }) {
  switch (kind) {
    case 'folder':
    case 'group':
      return <FolderIcon size={size} />;
    case 'archive':
      return <ArchiveIcon size={size} />;
    case 'note':
      return <FileTextIcon size={size} />;
    case 'image':
      return <ImageIcon size={size} />;
    case 'file':
      return <FileIcon size={size} />;
  }
}

/**
 * Unified Base Node for FileLane's React Flow workspace.
 *
 * Centralizes:
 * - Surface styling, selection rings, hover elevation, and lineage state classes
 * - Optional floating filename label above the card
 * - Typed default left (`in`) / right (`out`) connection handles
 * - Unified `NodeToolbar` with built-in Duplicate & Delete actions plus a
 *   `toolbarActions` extension slot for specialized nodes
 */
export function BaseCanvasNode({
  item,
  selected = false,
  lineageRole,
  floatingLabel = null,
  className,
  style,
  inputPort,
  outputPort,
  showToolbar = true,
  showFormatBadge = true,
  toolbarActions,
  resizer,
  children,
}: BaseCanvasNodeProps) {
  const actions = useWorkspaceActions();
  const portColor = getPortColor(item.kind) ?? DEFAULT_PORT_COLOR;
  const formatBadge = showFormatBadge ? getFormatBadge(item) : null;

  const inColor = inputPort?.color ?? portColor;
  const outColor = outputPort?.color ?? portColor;
  const inTop = inputPort?.top;
  const outTop = outputPort?.top;

  const defaultInStyle = useMemo<CSSProperties>(
    () => ({
      background: inColor,
      borderColor: 'var(--card)',
      ...(inTop !== undefined ? { top: inTop } : {}),
    }),
    [inColor, inTop],
  );

  const defaultOutStyle = useMemo<CSSProperties>(
    () => ({
      background: outColor,
      borderColor: 'var(--card)',
      ...(outTop !== undefined ? { top: outTop } : {}),
    }),
    [outColor, outTop],
  );

  const handleDuplicate = (event: MouseEvent<HTMLButtonElement>): void => {
    stopNodeEvent(event);
    actions.duplicateItems([item.id]);
  };

  const handleDelete = (event: MouseEvent<HTMLButtonElement>): void => {
    stopNodeEvent(event);
    if (isLocked) {
      return;
    }
    actions.removeItems([item.id]);
  };

  const handleToggleLock = (event: MouseEvent<HTMLButtonElement>): void => {
    stopNodeEvent(event);
    actions.toggleLock([item.id]);
  };

  const handleBranch = (event: MouseEvent<HTMLButtonElement>): void => {
    stopNodeEvent(event);
    actions.branchItem(item.id);
  };

  const isFocused = actions.focusedContainerId === item.id;
  const isReceded =
    actions.focusedContainerId !== null &&
    actions.focusedContainerId !== item.id &&
    item.parentGroupId !== actions.focusedContainerId;
  const isDropTarget = actions.dropTargetFolderId === item.id;
  const isRefCard = item.metadata.isRef === true;
  const isLocked = isItemLocked(item);

  const rootClassName = [
    'fl-rf-node',
    `fl-rf-node--${item.kind}`,
    selected ? 'fl-rf-node--selected' : '',
    isFocused ? 'fl-rf-node--focused' : '',
    isReceded ? 'fl-rf-node--receded' : '',
    isDropTarget ? 'fl-rf-node--drop-target' : '',
    isRefCard ? 'fl-rf-node--ref' : '',
    isLocked ? 'fl-rf-node--locked' : '',
    lineageRole ? `fl-rf-node--lineage-${lineageRole}` : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <>
      {/* Hidden toolbars still subscribe to the entire node selection in XYFlow. */}
      {showToolbar && selected ? (
        <NodeToolbar
          nodeId={item.id}
          isVisible={selected}
          position={Position.Top}
          offset={floatingLabel ? 26 : 8}
          className="fl-rf-node-toolbar nodrag nopan"
        >
          {toolbarActions}
          <button
            type="button"
            className="fl-rf-toolbar-btn"
            title="复制创建分支并建立衍生连线"
            aria-label={`创建分支 ${item.title}`}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={handleBranch}
          >
            分支
          </button>
          <button
            type="button"
            className="fl-rf-toolbar-btn"
            title="创建画布副本，保留原文件路径"
            aria-label={`创建副本 ${item.title}`}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={handleDuplicate}
          >
            副本
          </button>
          <button
            type="button"
            className={
              isLocked ? 'fl-rf-toolbar-btn fl-rf-toolbar-btn--locked' : 'fl-rf-toolbar-btn'
            }
            title={isLocked ? '解锁节点（恢复拖动、缩放与删除）' : '锁定节点（防止误拖动与误删除）'}
            aria-label={isLocked ? `解锁 ${item.title}` : `锁定 ${item.title}`}
            aria-pressed={isLocked}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={handleToggleLock}
          >
            {isLocked ? (
              <>
                <LockOpenIcon size={11} />
                <span>解锁</span>
              </>
            ) : (
              <>
                <LockIcon size={11} />
                <span>锁定</span>
              </>
            )}
          </button>
          <button
            type="button"
            className="fl-rf-toolbar-btn fl-rf-toolbar-btn--danger"
            title={isLocked ? '节点已锁定，请先解锁' : '删除'}
            aria-label={`删除 ${item.title}`}
            disabled={isLocked}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={handleDelete}
          >
            删除
          </button>
        </NodeToolbar>
      ) : null}

      <div className={rootClassName} style={style} data-item-id={item.id} data-item-kind={item.kind}
        title={floatingLabel && item.kind !== 'note' ? floatingLabel : undefined}>
        {selected && !isLocked && resizer ? <div className="fl-rf-resizer-anchor">{resizer}</div> : null}
        {floatingLabel ? (
          <div className="fl-rf-floating-label" title={floatingLabel}>
            {isRefCard ? <span className="fl-rf-ref-pill">引用</span> : null}
            {/* Low-zoom note atlas and note text intentionally retain their existing rendering. */}
            {item.kind === 'note' ? floatingLabel : <MiddleEllipsis className="fl-rf-floating-file-name" text={floatingLabel}/>}
          </div>
        ) : null}

        {isLocked ? (
          <button
            type="button"
            className="fl-rf-lock-badge nodrag nopan"
            data-testid="node-lock-badge"
            title="已锁定，点击解锁"
            aria-label={`解锁 ${item.title}`}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={handleToggleLock}
          >
            <LockIcon size={11} />
          </button>
        ) : null}

        {item.sourcePath && (item.kind === 'file' || item.kind === 'image' || item.kind === 'archive') ? (
          <NodeFileProgress path={item.sourcePath} />
        ) : null}
        {formatBadge ? (
          <span
            className="fl-rf-format-badge"
            style={{ background: formatBadge.bg, color: formatBadge.fg }}
            title={`格式：${formatBadge.label}`}
          >
            {formatBadge.label}
          </span>
        ) : null}

        <Handle
          id="in"
          className="fl-rf-handle fl-rf-handle--in"
          type="target"
          position={Position.Left}
          title={INPUT_PORT_TOOLTIP}
          data-port="in"
          data-port-color={inColor}
          style={defaultInStyle}
        />

        {children}

        <Handle
          id="out"
          className="fl-rf-handle fl-rf-handle--out"
          type="source"
          position={Position.Right}
          title={OUTPUT_PORT_TOOLTIP}
          data-port="out"
          data-port-color={outColor}
          style={defaultOutStyle}
        />
      </div>
    </>
  );
}
