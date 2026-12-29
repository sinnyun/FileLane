import { CheckIcon, PencilIcon } from '@shared/icons';
import { noteContent } from '../../logic/notePreview';
import { NoteOverviewContext, useNoteOverview } from '../noteOverviewStore';
import './OverviewNote.css';
import { useContext, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import type { CanvasItem } from '@shared/domain';
import type { LineageNodeRole } from '../../logic/lineage';
import { useWorkspaceActions } from '../../types/workspaceActions';
import { BaseCanvasNode } from './BaseCanvasNode';
import { isItemLocked, stopNodeEvent } from './helpers';

export interface NoteNodeProps {
  item: CanvasItem;
  selected?: boolean;
  lineageRole?: LineageNodeRole;
}

/**
 * Lattice dog-ear editable document node extending BaseCanvasNode:
 * - Signature 16px top-right folded corner
 * - Double-click or click 编辑 to toggle live inline scrollable textarea
 * - Automatic save with live character count
 */
export function NoteNode({ item, selected, lineageRole }: NoteNodeProps) {
  const actions = useWorkspaceActions();
  const content = noteContent(item);
  const isLocked = isItemLocked(item);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(content);

  const startEditing = (): void => {
    if (isLocked) {
      return;
    }
    setDraft(content);
    setEditing(true);
  };

  const commit = (): void => {
    setEditing(false);
    const trimmed = draft.trim();
    if (trimmed !== content.trim()) {
      actions.updateItemMetadata(item.id, {
        content: trimmed || null,
        summary: trimmed || null,
      });
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      setEditing(false);
      setDraft(content);
    } else if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      commit();
    }
  };

  const handleToolbarEdit = (event: MouseEvent<HTMLButtonElement>): void => {
    stopNodeEvent(event);
    if (editing) {
      commit();
    } else {
      startEditing();
    }
  };

  // The component itself is never replaced: a draft remains live even if the
  // camera moves while editing. The NodeWrapper above still owns native input.
  const compact = useNoteOverview(item);
  const showingCompact = compact && !selected && !editing && !lineageRole;
  const wasCompact = useRef(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const overview = useContext(NoteOverviewContext);
  useLayoutEffect(() => {
    if (wasCompact.current && !showingCompact) {
      const wrapper = bodyRef.current?.closest<HTMLDivElement>('.react-flow__node');
      if (wrapper) overview?.restored(item.id,wrapper);
    }
    wasCompact.current = showingCompact;
  },[showingCompact,overview,item.id]);
  // XYFlow's actual wrapper paints the already-small paper card. No extra
  // DOM, duplicate hit proxy, alternate graph or cached screenshot is needed.
  if (showingCompact) return null;

  return (
    <BaseCanvasNode
      item={item}
      selected={selected}
      lineageRole={lineageRole}
      floatingLabel={item.title}
      showFormatBadge={false}
      className="fl-rf-node--dogear"
      toolbarActions={
        <button
          type="button"
          className="fl-rf-toolbar-btn"
          title={isLocked ? '节点已锁定，请先解锁' : editing ? '保存笔记 (Ctrl+Enter)' : '编辑笔记正文'}
          disabled={isLocked && !editing}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={handleToolbarEdit}
        >
          {editing ? <CheckIcon size={11} aria-hidden="true" />: <PencilIcon size={11} aria-hidden="true" />}{editing ? '完成' : '编辑'}
        </button>
      }
    >
      <div
        ref={bodyRef}
        className="fl-rf-note-body"
        onDoubleClick={(event) => {
          event.stopPropagation();
          if (!editing) {
            startEditing();
          }
        }}
      >
        <div className="fl-rf-note-dogear-flap" aria-hidden="true" />
        <div className="fl-rf-note-header-row">
          <div className="fl-rf-note-title" title={item.title}>
            {item.title.replace(/\.(md|markdown|txt)$/i, '')}
          </div>
          <button
            type="button"
            className="fl-rf-note-toggle nodrag nopan"
            title={isLocked ? '节点已锁定，请先解锁' : editing ? '收起为摘要卡' : '展开实时编辑'}
            disabled={isLocked && !editing}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              if (editing) {
                commit();
              } else {
                startEditing();
              }
            }}
          >
            {editing ? <CheckIcon size={11} aria-hidden="true" />: <PencilIcon size={11} aria-hidden="true" />}{editing ? '完成' : '编辑'}
          </button>
        </div>
        {editing ? (
          <div className="fl-rf-note-editor nodrag nowheel">
            <textarea
              className="fl-rf-note-textarea"
              value={draft}
              autoFocus
              placeholder="输入文档摘要或备注…（Ctrl+Enter 保存）"
              onChange={(event) => setDraft(event.target.value)}
              onBlur={commit}
              onKeyDown={handleKeyDown}
            />
            <span className="fl-rf-note-counter">{draft.length} 字 · 编辑中</span>
          </div>
        ) : content ? (
          <>
            <p className="fl-rf-note-excerpt">{content}</p>
            <div className="fl-rf-note-status">已保存 · {content.length} 字</div>
          </>
        ) : (
          <div className="fl-rf-note-skeleton" aria-hidden="true">
            <span style={{ width: '92%' }} />
            <span style={{ width: '78%' }} />
            <span style={{ width: '58%' }} />
          </div>
        )}
      </div>
    </BaseCanvasNode>
  );
}
