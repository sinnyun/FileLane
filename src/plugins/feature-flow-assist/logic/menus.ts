import { PencilIcon, ClipboardIcon, LockIcon, PlusIcon, RedoIcon, TrashIcon, LinkIcon } from '@shared/icons';
import type { Context } from 'cordis';
import type { CanvasItem, CanvasRelation, CanvasRelationKind } from '@shared/domain';

function editableDirection(relation:CanvasRelation|null){
  return !!relation && relation.kind!=='contains' &&
    !relation.id.startsWith('rel-stage-') && !relation.id.startsWith('rel-branch-');
}

function readNoteContent(item: CanvasItem): string {
  for (const val of [item.metadata.content, item.metadata.summary, item.metadata.excerpt]) {
    if (typeof val === 'string' && val.trim().length > 0) {
      return val;
    }
  }
  return '';
}

function writeClipboardText(text: string): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text);
  }
  return Promise.reject(new Error('当前环境不支持剪贴板写入'));
}

function createInsertedNoteItem(center: { x: number; y: number }): CanvasItem {
  const width = 180;
  const height = 100;
  return {
    id: `note-mid-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    kind: 'note',
    title: '中继笔记',
    sourcePath: null,
    archiveSource: null,
    mimeType: 'text/markdown',
    position: { x: Math.round(center.x - width / 2), y: Math.round(center.y - height / 2) },
    size: { width, height },
    rotation: 0,
    zIndex: 10,
    parentGroupId: null,
    displayUrl: null,
    loadedLod: 'lod0',
    metadata: {},
  };
}

export function registerGraphContextMenus(ctx: Context): () => void {
  const disposers: Array<() => void> = [];

  disposers.push(
    ctx.ui.registerContextMenuItem({
      id: 'rf-node-rename',
      label: '重命名', icon: PencilIcon,
      resolveLabel: ({hasFileMenu})=>hasFileMenu?'修改节点标题':'重命名',
      hint: 'F2',
      resolveHint: ({hasFileMenu})=>hasFileMenu?undefined:'F2',
      order: 13,
      group: 'edit',
      when: ({ items }) => items.length === 1,
      isDisabled: ({ items }) => items[0]?.metadata.locked === true,
      onSelect: (targetIds) => {
        const itemId = targetIds[0];
        if (itemId) {
          ctx.ui.openRenameDialog(itemId);
        }
      },
    }),
    ctx.ui.registerContextMenuItem({
      id: 'rf-node-copy-note',
      label: '复制笔记内容', icon: ClipboardIcon,
      order: 22,
      group: 'utility',
      when: ({ items }) =>
        items.length === 1 &&
        items[0]!.kind === 'note' &&
        readNoteContent(items[0]!).length > 0,
      onSelect: (targetIds) => {
        const itemId = targetIds[0];
        const item = itemId ? ctx.canvasState.getState().items.get(itemId) : undefined;
        const content = item ? readNoteContent(item) : '';
        if (!content) {
          return;
        }
        void writeClipboardText(content)
          .then(() => {
            ctx.ui.pushToast('已复制笔记内容', 'success', 1600);
          })
          .catch(() => {
            ctx.ui.pushToast('剪贴板不可用，无法复制笔记内容', 'warning', 2200);
          });
      },
    }),
    ctx.ui.registerContextMenuItem({
      id: 'lattice-toggle-lock',
      label: '锁定 / 解锁', icon: LockIcon,
      hint: 'Lock',
      order: 75,
      group: 'lock',
      when: ({ targetIds }) => targetIds.length > 0,
      resolveLabel: ({ items }) => {
        if (items.length === 0) {
          return '锁定';
        }
        const allLocked = items.every((item) => item.metadata.locked === true);
        if (items.length === 1) {
          return allLocked ? '解锁' : '锁定';
        }
        return allLocked ? `解锁所选 (${items.length})` : `锁定所选 (${items.length})`;
      },
      onSelect: (targetIds) => {
        if (targetIds.length === 0) {
          return;
        }
        const items = ctx.canvasState.getState().items;
        const targets = targetIds
          .map((id) => items.get(id))
          .filter((item): item is CanvasItem => Boolean(item));
        if (targets.length === 0) {
          return;
        }
        const shouldUnlock = targets.every((item) => item.metadata.locked === true);
        const upserts = targets.map((item) => {
          const nextMeta = { ...item.metadata };
          if (shouldUnlock) {
            delete nextMeta.locked;
          } else {
            nextMeta.locked = true;
          }
          return { ...item, metadata: nextMeta };
        });
        ctx.canvasState.commitGraph({ upserts });
        ctx.ui.pushToast(
          targets.length === 1
            ? shouldUnlock
              ? `已解锁「${targets[0]!.title}」`
              : `已锁定「${targets[0]!.title}」`
            : shouldUnlock
              ? `已解锁 ${targets.length} 个节点`
              : `已锁定 ${targets.length} 个节点`,
          'info',
          1800,
        );
      },
    }),
  );

  const relationKindOptions: Array<{
    kind: CanvasRelationKind;
    label: string;
    order: number;
  }> = [
    { kind: 'link', label: '设为 关联 (link)', order: 10 },
    { kind: 'reference', label: '设为 引用 (reference)', order: 11 },
    { kind: 'contains', label: '设为 包含 (contains)', order: 12 },
    { kind: 'derived', label: '设为 衍生 (derived)', order: 13 },
  ];

  for (const { kind, label, order } of relationKindOptions) {
    disposers.push(
      ctx.ui.registerContextMenuItem({
        id: `rf-edge-kind-${kind}`,
        label, icon: LinkIcon,
        order,
        scope: 'edge',
        group: 'edge-kind',
        when: ({ relation }) => relation !== null,
        isChecked: ({ relation }) => relation?.kind === kind,
        isDisabled: ({ relation }) => {
          if (!relation || relation.kind === kind) {
            return false;
          }
          return (
            ctx.canvasState.validateConnection({
              sourceId: relation.sourceId,
              targetId: relation.targetId,
              kind,
              sourceHandle: relation.sourceHandle ?? null,
              targetHandle: relation.targetHandle ?? null,
              excludeRelationId: relation.id,
            }) !== true
          );
        },
        onSelect: (_targetIds, menuCtx) => {
          const relId = menuCtx?.edgeId;
          if (!relId) {
            return;
          }
          const stateSnap = ctx.canvasState.getState();
          const existing = stateSnap.relations.get(relId);
          if (!existing || existing.kind === kind) {
            return;
          }
          const verdict = ctx.canvasState.validateConnection({
            sourceId: existing.sourceId,
            targetId: existing.targetId,
            kind,
            sourceHandle: existing.sourceHandle ?? null,
            targetHandle: existing.targetHandle ?? null,
            excludeRelationId: existing.id,
          });
          if (verdict !== true) {
            ctx.emit('canvas:connection-rejected', {
              sourceId: existing.sourceId,
              targetId: existing.targetId,
              reason: verdict,
            });
            ctx.ui.pushToast(`无法切换为 ${kind}：${verdict}`, 'warning', 2400);
            return;
          }
          const next = Array.from(stateSnap.relations.values()).map((r) =>
            r.id === relId ? { ...r, kind } : r,
          );
          ctx.emit('intent:set-relations', { relations: next });
        },
      }),
    );
  }

  disposers.push(
    ctx.ui.registerContextMenuItem({
      id: 'rf-edge-edit-label',
      label: '编辑连线标签', icon: PencilIcon,
      order: 20,
      scope: 'edge',
      group: 'edge-edit',
      when: ({ relation }) => relation !== null,
      onSelect: (_targetIds, menuCtx) => {
        const relId = menuCtx?.edgeId;
        if (relId) {
          ctx.ui.openEdgeLabelDialog(relId);
        }
      },
    }),
    ctx.ui.registerContextMenuItem({
      id: 'rf-edge-insert-note',
      label: '在连线上插入节点', icon: PlusIcon,
      order: 21,
      scope: 'edge',
      group: 'edge-edit',
      when: ({ relation }) => editableDirection(relation) && relation?.kind!=='derived',
      onSelect: (_targetIds, menuCtx) => {
        const relId = menuCtx?.edgeId;
        if (!relId) {
          return;
        }
        const stateSnap = ctx.canvasState.getState();
        const rel = stateSnap.relations.get(relId);
        if (!rel) {
          return;
        }
        const src = stateSnap.items.get(rel.sourceId);
        const tgt = stateSnap.items.get(rel.targetId);
        const center =
          src && tgt
            ? {
                x: (src.position.x + src.size.width / 2 + tgt.position.x + tgt.size.width / 2) / 2,
                y: (src.position.y + src.size.height / 2 + tgt.position.y + tgt.size.height / 2) / 2,
              }
            : { x: 160, y: 120 };
        ctx.emit('intent:insert-on-relation', {
          relationId: relId,
          item: createInsertedNoteItem(center),
        });
      },
    }),
    ctx.ui.registerContextMenuItem({
      id: 'rf-edge-reverse',
      label: '反转连线方向', icon: RedoIcon,
      order: 22,
      scope: 'edge',
      group: 'edge-edit',
      when: ({ relation }) => editableDirection(relation),
      onSelect: (_targetIds, menuCtx) => {
        const relId = menuCtx?.edgeId;
        if (!relId) {
          return;
        }
        const stateSnap = ctx.canvasState.getState();
        const existing = stateSnap.relations.get(relId);
        if (!existing || !editableDirection(existing)) {
          return;
        }
        const verdict = ctx.canvasState.validateConnection({
          sourceId: existing.targetId,
          targetId: existing.sourceId,
          kind: existing.kind,
          sourceHandle: existing.targetHandle ?? null,
          targetHandle: existing.sourceHandle ?? null,
          excludeRelationId: existing.id,
        });
        if (verdict !== true) {
          ctx.emit('canvas:connection-rejected', {
            sourceId: existing.targetId,
            targetId: existing.sourceId,
            reason: verdict,
          });
          ctx.ui.pushToast(`无法反转连线：${verdict}`, 'warning', 2400);
          return;
        }
        const next = Array.from(stateSnap.relations.values()).map((r) =>
          r.id === relId
            ? {
                ...r,
                sourceId: existing.targetId,
                targetId: existing.sourceId,
                sourceHandle: existing.targetHandle ?? null,
                targetHandle: existing.sourceHandle ?? null,
              }
            : r,
        );
        ctx.emit('intent:set-relations', { relations: next });
        ctx.ui.pushToast('已反转连线方向', 'success', 1600);
      },
    }),
    ctx.ui.registerContextMenuItem({
      id: 'rf-edge-delete',
      label: '删除连线', icon: TrashIcon,
      hint: 'Del',
      order: 90,
      scope: 'edge',
      group: 'edge-danger',
      danger: true,
      when: ({ relation }) => relation !== null,
      onSelect: (_targetIds, menuCtx) => {
        const relId = menuCtx?.edgeId;
        if (relId) {
          ctx.emit('intent:remove-relations', { ids: [relId] });
        }
      },
    }),
  );

  return () => {
    for (const dispose of disposers) {
      dispose();
    }
  };
}
