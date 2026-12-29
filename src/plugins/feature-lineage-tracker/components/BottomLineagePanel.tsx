import { ArchiveIcon, ArrowRightIcon, CheckIcon, Columns2Icon, FileIcon, FolderIcon, ImageIcon, ChevronDownIcon, ChevronUpIcon, FileTextIcon, FolderKanbanIcon, FolderOpenIcon, LayersIcon, LinkIcon, NetworkIcon, PencilIcon, PinIcon, PinOffIcon, PlusIcon, SearchIcon, XIcon } from '@shared/icons';
import { MiddleEllipsis } from '@shared/MiddleEllipsis';
import { getProjectIntelligenceLike } from '../logic/intelMerge';
import { ObjectLinks } from './ObjectLinks';
import type { Context } from 'cordis';
import { FileBrowserThumb } from '@core/file-browser/components/FileBrowserThumb';
import { mediaCategoryOf, normalizeMediaExtension } from '@core/file-browser/logic/media-formats';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type { CanvasItem, CanvasItemKind, CanvasRelation, CanvasRelationKind, EvolutionKind } from '@shared/domain';
import {
  LINEAGE_LAYER_META,
  buildBottomLineageSnapshot,
  deriveDirectoryPairs,
  type BottomLineageNode,
} from '../logic/bottomLineage';
import type { IntelEdgeMeta } from '../logic/intelMerge';
import './BottomLineagePanel.css';

const RELATION_KINDS: readonly CanvasRelationKind[] = ['link', 'reference', 'contains', 'derived'];
const RELATION_KIND_COLORS: Record<CanvasRelationKind, string> = {
  link: '#60a5fa',
  reference: '#fbbf24',
  contains: '#34d399',
  derived: '#c084fc',
};

const KIND_LABELS: Record<CanvasItemKind, string> = {
  image: 'IMG',
  file: 'DOC',
  folder: 'DIR',
  group: 'GRP',
  note: 'TXT',
  archive: 'ZIP',
};

function NodeKindIcon({ kind, size = 14 }: { kind: CanvasItemKind; size?: number }) {
  const Icon = { image: ImageIcon, file: FileIcon, folder: FolderIcon, group: FolderKanbanIcon, note: FileTextIcon, archive: ArchiveIcon }[kind] ?? FileIcon;
  return (
    <span
      className="fl-bl-kind-badge"
      aria-hidden="true"
      style={{ fontSize: 9, fontWeight: 700, opacity: 0.78 }}
    >
      <Icon size={size} aria-hidden="true" />
      {KIND_LABELS[kind] ?? 'ITEM'}
    </span>
  );
}

function LineageThumb({ ctx, item }: { ctx?: Context; item?: CanvasItem }) {
  const file = useMemo(() => {
    if (!item || (!item.sourcePath && !item.displayUrl && item.kind !== 'folder')) return;
    const path = item.sourcePath ?? '';
    const isDir = item.kind === 'folder';
    return {
      path,
      isDir,
      name: item.title,
      ext: normalizeMediaExtension(path || item.title).slice(1),
      category: isDir ? ('folder' as const) : mediaCategoryOf(path || item.title),
      mtimeMs: typeof item.metadata.mtimeMs === 'number' ? item.metadata.mtimeMs : 0,
      cachedThumbUrls: item.displayUrl ? [item.displayUrl] : undefined,
    };
  }, [item]);
  if (!item) return null;
  if (!file) return <NodeKindIcon kind={item.kind} />;
  return <FileBrowserThumb ctx={ctx} item={file} className="fl-rf-lineage-thumb" />;
}

export type BottomLineageMode = 'chain' | 'pairs' | 'objects' | 'materials';

export interface BottomLineagePanelProps {
  pairFolder?:string;
  ctx?: Context;
  items: ReadonlyMap<string, CanvasItem>;
  relations: ReadonlyMap<string, CanvasRelation>;
  selectedIds: readonly string[];
  pinnedCenterId: string | null;
  compareIds: readonly string[];
  height: number;
  onHeightChange: (nextHeight: number) => void;
  onClose: () => void;
  onPinCenter: (id: string | null) => void;
  onLocateItem: (id: string) => void;
  onAddCompare: (id: string) => void;
  onRemoveCompare: (id: string) => void;
  onUpdateRelation: (relationId: string, patch: { kind?: CanvasRelationKind; label?: string | null }) => void;
  onRemoveRelation: (relationId: string) => void;
  onCreateRelation: (sourceId: string, targetId: string, kind: CanvasRelationKind) => void;
  intelEdgeMeta?: ReadonlyMap<string, IntelEdgeMeta>;
  onConfirmIntelEdge?: (sourceRelPath: string, targetRelPath: string, kind: EvolutionKind) => void;
  onRejectIntelEdge?: (sourceRelPath: string, targetRelPath: string, kind: EvolutionKind) => void;
}

const MIN_PANEL_HEIGHT = 170;
const MAX_PANEL_HEIGHT = 520;

export function BottomLineagePanel({
  ctx,
  items,
  relations,
  selectedIds,
  pinnedCenterId,
  pairFolder,
  compareIds,
  height,
  onHeightChange,
  onClose,
  onPinCenter,
  onLocateItem,
  onAddCompare,
  onRemoveCompare,
  onUpdateRelation,
  onRemoveRelation,
  onCreateRelation,
  intelEdgeMeta,
  onConfirmIntelEdge,
  onRejectIntelEdge,
}: BottomLineagePanelProps) {
  const [mode, setMode] = useState<BottomLineageMode>(pairFolder===undefined?'chain':'pairs');
  const [showStructural, setShowStructural] = useState(false);
  const [expandAll, setExpandAll] = useState(false);
  const [expandedBranches, setExpandedBranches] = useState<Set<string>>(() => new Set());
  const [selectedPairKey, setSelectedPairKey] = useState<string | null>(null);
  const [editingRelId, setEditingRelId] = useState<string | null>(null);
  const [editingNote, setEditingNote] = useState('');
  const [quickLinkKind, setQuickLinkKind] = useState<CanvasRelationKind>('reference');
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => () => dragCleanupRef.current?.(), []);

  const materialDetails=ctx ? getProjectIntelligenceLike(ctx)?.renderMaterialDetails?.() : null;
  const followedId = selectedIds[0] ?? null;
  const activeCenterId =
    pinnedCenterId && items.has(pinnedCenterId) ? pinnedCenterId : followedId;
  const centerItem = activeCenterId ? items.get(activeCenterId) ?? null : null;

  const snapshot = useMemo(
    () =>
      buildBottomLineageSnapshot(items, relations, activeCenterId, {
        expandedBranches,
        showStructural,
        expandAll,
      }),
    [activeCenterId, expandAll, expandedBranches, items, relations, showStructural],
  );

  const [scoped, setScoped] = useState(pairFolder!==undefined);
  const scopedPairs = scoped && ctx && pairFolder!==undefined ? getProjectIntelligenceLike(ctx)?.getSnapshot()?.directoryPairs.filter(
    p=>[p.sourceFolder,p.targetFolder].some(folder=>folder.toLowerCase()===pairFolder.toLowerCase())
  ) : undefined;
  const pairGroups = useMemo(
    () => deriveDirectoryPairs(items, relations),
    [items, relations],
  );

  const activePairGroup = useMemo(() => {
    if (pairGroups.length === 0) {
      return null;
    }
    return pairGroups.find((g) => g.key === selectedPairKey) ?? pairGroups[0]!;
  }, [pairGroups, selectedPairKey]);

  const compareItems = useMemo(
    () =>
      compareIds
        .map((id) => items.get(id))
        .filter((it): it is CanvasItem => Boolean(it)),
    [compareIds, items],
  );

  const handleToggleBranch = useCallback((nodeId: string) => {
    setExpandedBranches((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) {
        next.delete(nodeId);
      } else {
        next.add(nodeId);
      }
      return next;
    });
  }, []);

  const handleResizeStart = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) {
        return;
      }
      event.preventDefault();
      dragCleanupRef.current?.();
      const startY = event.clientY;
      const startHeight = height;
      let rafId: number | null = null;
      let pendingHeight: number | null = null;

      const flushHeight = () => {
        rafId = null;
        if (pendingHeight !== null) {
          const next = pendingHeight;
          pendingHeight = null;
          onHeightChange(next);
        }
      };

      const onMove = (moveEvent: PointerEvent) => {
        const maxH =
          typeof window !== 'undefined'
            ? Math.min(MAX_PANEL_HEIGHT, Math.round(window.innerHeight * 0.56))
            : MAX_PANEL_HEIGHT;
        pendingHeight = Math.max(
          MIN_PANEL_HEIGHT,
          Math.min(maxH, Math.round(startHeight + (startY - moveEvent.clientY))),
        );
        if (rafId === null) {
          rafId = window.requestAnimationFrame(flushHeight);
        }
      };
      const cleanup = () => {
        if (rafId !== null) {
          window.cancelAnimationFrame(rafId);
          rafId = null;
        }
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', cleanup);
        dragCleanupRef.current = null;
      };
      dragCleanupRef.current = cleanup;
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', cleanup);
    },
    [height, onHeightChange],
  );

  const beginEditRelation = (relId: string, currentLabel: string | null) => {
    setEditingRelId(relId);
    setEditingNote(currentLabel ?? '');
  };

  const commitEditRelation = (relId: string) => {
    const trimmed = editingNote.trim();
    onUpdateRelation(relId, { label: trimmed.length > 0 ? trimmed : null });
    setEditingRelId(null);
  };

  const dragFile = (event: ReactPointerEvent<HTMLElement>, item?: CanvasItem) => {
    if (!item || item.kind === 'folder' || item.kind === 'group') return;
    if ((event.target as Element).closest('button') && event.currentTarget.tagName !== 'BUTTON') return;
    ctx?.ui.startCanvasFileDrag(event, { item });
  };

  const renderChainCard = (node: BottomLineageNode) => {
    const isCenter = node.hop === 0;
    const isCompared = compareIds.includes(node.id);
    const hopLabel =
      node.hop === 0
        ? '中心'
        : node.hop < 0
          ? `上游 ${Math.abs(node.hop)}`
          : `下游 ${node.hop}`;

    return (
      <div
        key={node.id}
        className={isCenter ? 'fl-rf-lineage-card is-center' : 'fl-rf-lineage-card'}
        onPointerDown={(event) => dragFile(event, node.item)}
        data-lineage-hop={node.hop}
      >
        <div className="fl-rf-lineage-card-head">
          <LineageThumb ctx={ctx} item={node.item} />
          <MiddleEllipsis className="fl-rf-lineage-card-title" text={node.item.title}/>
          <span className="fl-rf-lineage-hop">{hopLabel}</span>
        </div>
        {node.parentDirLabel ? (
          <div className="fl-rf-lineage-card-sub" title={node.item.sourcePath ?? undefined}>
            {node.parentDirLabel}
          </div>
        ) : null}
        <div className="fl-rf-lineage-card-actions">
          <button
            type="button"
            className="fl-rf-lineage-mini-btn"
            onClick={() => onLocateItem(node.id)}
            title="在主画布定位并居中"
          ><SearchIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
            定位
          </button>
          {!isCenter ? (
            <button
              type="button"
              className="fl-rf-lineage-mini-btn"
              onClick={() => onPinCenter(node.id)}
              title="将此节点设为关联中心并固定"
            ><PinIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
              设中心
            </button>
          ) : null}
          {!isCenter && (node.hasMoreNeighbors || node.isExpanded) ? (
            <button
              type="button"
              className={
                node.isExpanded
                  ? 'fl-rf-lineage-mini-btn is-active'
                  : 'fl-rf-lineage-mini-btn'
              }
              onClick={() => handleToggleBranch(node.id)}
              title={node.isExpanded ? '收起下一跳分支' : '继续展开下一跳关联'}
            >{node.isExpanded ? <ChevronUpIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" /> : <ChevronDownIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />}
              {node.isExpanded ? '收起分支' : '+ 展开'}
            </button>
          ) : null}
          <button
            type="button"
            className="fl-rf-lineage-mini-btn"
            disabled={isCompared}
            onClick={() => onAddCompare(node.id)}
            title="加入临时对照区（不会创建正式关系）"
          ><Columns2Icon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
            {isCompared ? '已对照' : '对照'}
          </button>
        </div>
      </div>
    );
  };

  return (
    <section
      data-canvas-drag-source=""
      onDragStart={(event) => event.preventDefault()}
      className="fl-rf-bottom-lineage nodrag nopan"
      data-testid="bottom-lineage-panel"
      aria-label="底部关联面板"
      style={{ height: `${height}px` }}
    >
      <div
        className="fl-rf-bottom-lineage-resizer"
        onPointerDown={handleResizeStart}
        title="拖动调整关联面板高度"
      />
      <header className="fl-rf-bottom-lineage-bar">
        <div className="fl-rf-bottom-lineage-left">
          <div className="fl-rf-bottom-lineage-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'chain'}
              className={mode === 'chain' ? 'fl-rf-quick-pill is-active' : 'fl-rf-quick-pill'}
              onClick={() => setMode('chain')}
            ><NetworkIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
              查看上下游
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'pairs'}
              className={mode === 'pairs' ? 'fl-rf-quick-pill is-active' : 'fl-rf-quick-pill'}
              onClick={() => setMode('pairs')}
            ><FolderKanbanIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
              目录配对 ({scopedPairs?.length ?? pairGroups.length})
            </button>
            {materialDetails && <button type="button" role="tab" aria-selected={mode==='materials'} className="fl-rf-quick-pill" onClick={()=>setMode('materials')}><FileTextIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />物料详情</button>}
            {ctx && <button type="button" role="tab"  aria-selected={mode === 'objects'} className="fl-rf-quick-pill" onClick={()=>setMode('objects')}><LinkIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />文件关系</button>}
          </div>
          <MiddleEllipsis className="fl-rf-bottom-lineage-center" text={centerItem ? `中心：${centerItem.title}` : '未选择对象'} title={centerItem?.title ?? '未选择对象'}/>
          <button
            type="button"
            className={pinnedCenterId ? 'fl-rf-quick-pill is-active' : 'fl-rf-quick-pill'}
            disabled={!pinnedCenterId && !followedId}
            onClick={() => {
              if (pinnedCenterId) {
                onPinCenter(null);
              } else if (followedId) {
                onPinCenter(followedId);
              }
            }}
            title={pinnedCenterId ? '取消固定，恢复跟随当前选区' : '固定当前对象为中心'}
          >{pinnedCenterId ? <PinIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" /> : <PinOffIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />}
            {pinnedCenterId ? '已固定' : '跟随选区'}
          </button>
          <button
            type="button"
            className={showStructural ? 'fl-rf-quick-pill is-active' : 'fl-rf-quick-pill'}
            onClick={() => setShowStructural((v) => !v)}
            title="切换是否显示目录包含等结构线"
          ><NetworkIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
            结构线{!showStructural && snapshot.hiddenStructuralCount > 0 ? ` (隐藏 ${snapshot.hiddenStructuralCount})` : ''}
          </button>
          <button
            type="button"
            className={expandAll ? 'fl-rf-quick-pill is-active' : 'fl-rf-quick-pill'}
            onClick={() => setExpandAll((v) => !v)}
            title="在展开全部上下游关联链与仅看一跳之间切换"
          >{expandAll ? <LayersIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" /> : <LinkIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />}
            {expandAll ? '全链展开' : '仅看一跳'}
          </button>
        </div>

        <div className="fl-rf-bottom-lineage-right">
          <span className="fl-rf-bottom-lineage-stat">
            语义关系 {snapshot.totalSemanticEdgeCount}
            {compareItems.length > 0 ? ` · 对照 ${compareItems.length}` : ''}
          </span>
          {followedId ? (
            <button
              type="button"
              className="fl-rf-quick-pill"
              disabled={compareIds.includes(followedId)}
              onClick={() => onAddCompare(followedId)}
              title="将当前选中节点加入下方临时对照区（不写回主图关系）"
            ><PlusIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
              + 临时对照
            </button>
          ) : null}
          <button
            type="button"
            className="fl-rf-quick-pill"
            onClick={onClose}
            aria-label="关闭关联面板"
          ><XIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
            关闭
          </button>
        </div>
      </header>

      <div className="fl-rf-bottom-lineage-body">
        {mode==='materials' ? <div style={{padding:12,overflow:'auto',width:'100%'}}>{materialDetails??'请先开启项目分析'}</div> : mode==='pairs' && scopedPairs ? <div style={{padding:16,overflow:'auto',height:'100%'}}>
          <strong>{pairFolder || '根目录'} · 分析配对 {scopedPairs.reduce((n,g)=>n+g.count,0)}</strong>
          <button className="fl-rf-quick-pill" onClick={()=>setScoped(false)}><FolderOpenIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />查看全部目录</button>
          {scopedPairs.flatMap(g=>g.pairs.map((edge,index)=><div key={JSON.stringify([g.sourceFolder,g.targetFolder,index])}>
            {edge.sourceRelPath} → {edge.targetRelPath} · {edge.evidence}
          </div>))}
        </div> : mode === 'objects' ? (ctx && centerItem?.sourcePath && !centerItem.archiveSource && ['image','file'].includes(centerItem.kind)
          ? <ObjectLinks key={centerItem.sourcePath} ctx={ctx} path={centerItem.sourcePath} items={items} onLocate={onLocateItem}/>
          : <div className="fl-rf-lineage-empty">请选择一个文件</div>) : mode === 'chain' ? (
          <div className="fl-rf-lineage-chain-scroll">
            <div className="fl-rf-lineage-chain-main">
              {!activeCenterId ? (
                <div className="fl-rf-lineage-empty">
                  在主画布中点击任意节点，即可查看其上下游关联、展开多跳链路或加入临时对照。
                </div>
              ) : (
                <>
                  <div className="fl-rf-lineage-columns">
                    {!snapshot.columns.some((col) => col.hop < 0) ? (
                      <div className="fl-rf-lineage-col-wrap">
                        <div className="fl-rf-lineage-col">
                          <div className="fl-rf-lineage-col-title">上游</div>
                          <div className="fl-rf-lineage-col-empty">暂无上游</div>
                        </div>
                        <div className="fl-rf-lineage-connector" aria-hidden="true">
                          <ArrowRightIcon size={14} />
                        </div>
                      </div>
                    ) : null}
                    {snapshot.columns.map((col, colIdx) => (
                      <div key={col.hop} className="fl-rf-lineage-col-wrap">
                        {colIdx > 0 ? (
                          <div className="fl-rf-lineage-connector" aria-hidden="true">
                            <ArrowRightIcon size={14} />
                          </div>
                        ) : null}
                        <div className="fl-rf-lineage-col">
                          <div className="fl-rf-lineage-col-title">
                            {col.hop === 0
                              ? '当前中心'
                              : col.hop < 0
                                ? `上游跳 ${Math.abs(col.hop)}`
                                : `下游跳 ${col.hop}`}
                          </div>
                          {col.nodes.map(renderChainCard)}
                        </div>
                      </div>
                    ))}
                    {!snapshot.columns.some((col) => col.hop > 0) ? (
                      <div className="fl-rf-lineage-col-wrap">
                        <div className="fl-rf-lineage-connector" aria-hidden="true">
                          <ArrowRightIcon size={14} />
                        </div>
                        <div className="fl-rf-lineage-col">
                          <div className="fl-rf-lineage-col-title">下游</div>
                          <div className="fl-rf-lineage-col-empty">暂无下游</div>
                        </div>
                      </div>
                    ) : null}
                  </div>

                  {snapshot.edges.length > 0 ? (
                    <div className="fl-rf-lineage-edges-strip">
                      <div className="fl-rf-lineage-strip-title">
                        当前视图连线 ({snapshot.edges.length})
                      </div>
                      <div className="fl-rf-lineage-edge-chips">
                        {snapshot.edges.map((edge) => {
                          const src = items.get(edge.sourceId);
                          const dst = items.get(edge.targetId);
                          const layerMeta = LINEAGE_LAYER_META[edge.layer];
                          const isEditing = editingRelId === edge.id;
                          const intelMeta = intelEdgeMeta?.get(edge.id);
                          const isInferred = intelMeta && intelMeta.confidence !== 'confirmed';
                          return (
                            <div
                              key={edge.id}
                              className="fl-rf-lineage-edge-chip"
                              data-intel-confidence={intelMeta?.confidence}
                              style={{
                                borderColor: `${layerMeta.color}88`,
                                borderStyle: isInferred ? 'dashed' : 'solid',
                              }}
                            >
                              <span
                                className="fl-rf-lineage-edge-dot"
                                style={{ background: layerMeta.color }}
                              />
                              <span className="fl-rf-lineage-edge-names">
                                <MiddleEllipsis className="fl-rf-relation-filename" text={src?.title ?? edge.sourceId}/> → <MiddleEllipsis className="fl-rf-relation-filename" text={dst?.title ?? edge.targetId}/>
                              </span>
                               {edge.id.startsWith('object-link:') ? <button className="fl-rf-lineage-mini-btn" onClick={()=>setMode('objects')}><LinkIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />{edge.label} · 文件关系</button> : intelMeta ? (
                                <>
                                  <span style={{ fontSize: 10, opacity: 0.72 }}>
                                    {isInferred ? '推断' : '已确认'}
                                  </span>
                                  {isInferred && onConfirmIntelEdge ? (
                                    <button
                                      type="button"
                                      className="fl-rf-lineage-mini-btn"
                                      onClick={() =>
                                        onConfirmIntelEdge(
                                          intelMeta.sourceRelPath,
                                          intelMeta.targetRelPath,
                                          intelMeta.evolutionKind,
                                        )
                                      }
                                      title="确认此推断关系"
                                    >
                                      <CheckIcon size={14} /> 确认
                                    </button>
                                  ) : null}
                                  {onRejectIntelEdge ? (
                                    <button
                                      type="button"
                                      className="fl-rf-lineage-mini-btn is-danger"
                                      onClick={() =>
                                        onRejectIntelEdge(
                                          intelMeta.sourceRelPath,
                                          intelMeta.targetRelPath,
                                          intelMeta.evolutionKind,
                                        )
                                      }
                                      title="拒绝并永久屏蔽此推断关系"
                                    >
                                      <XIcon size={14} /> 拒绝
                                    </button>
                                  ) : null}
                                </>
                              ) : (
                                <>
                                  <span className="inline-flex items-center"><LinkIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" /><select
                                    className="fl-rf-lineage-kind-select"
                                    value={edge.kind}
                                    aria-label="关系类型"
                                    onChange={(e) =>
                                      onUpdateRelation(edge.id, {
                                        kind: e.target.value as CanvasRelationKind,
                                      })
                                    }
                                  >
                                    {RELATION_KINDS.map((k) => (
                                      <option key={k} value={k}>
                                        {k}
                                      </option>
                                    ))}
                                  </select></span>
                                  {isEditing ? (
                                    <input
                                      type="text"
                                      className="fl-rf-lineage-note-input"
                                      value={editingNote}
                                      autoFocus
                                      placeholder="备注…"
                                      onChange={(e) => setEditingNote(e.target.value)}
                                      onBlur={() => commitEditRelation(edge.id)}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                          commitEditRelation(edge.id);
                                        } else if (e.key === 'Escape') {
                                          setEditingRelId(null);
                                        }
                                      }}
                                    />
                                  ) : (
                                    <button
                                      type="button"
                                      className="fl-rf-lineage-mini-btn"
                                      onClick={() => beginEditRelation(edge.id, edge.label)}
                                      title="编辑连线备注"
                                    ><PencilIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
                                      {edge.label || '备注'}
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    className="fl-rf-lineage-mini-btn is-danger"
                                    onClick={() => onRemoveRelation(edge.id)}
                                    title="删除此关系"
                                  >
                                    <XIcon size={14} />
                                  </button>
                                </>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ) : null}
                </>
              )}

              {compareItems.length > 0 ? (
                <div className="fl-rf-lineage-compare" data-testid="lineage-compare-section">
                  <div className="fl-rf-lineage-compare-head">
                    <span>临时对照区 · 无业务边 ({compareItems.length})</span>
                    {activeCenterId ? (
                      <label className="fl-rf-lineage-promote-kind"><LinkIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
                        <span>转正类型</span>
                        <select
                          className="fl-rf-lineage-kind-select"
                          value={quickLinkKind}
                          onChange={(e) => setQuickLinkKind(e.target.value as CanvasRelationKind)}
                        >
                          {RELATION_KINDS.map((k) => (
                            <option key={k} value={k}>
                              {k}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : null}
                  </div>
                  <div className="fl-rf-lineage-compare-row">
                    {compareItems.map((cmp) => (
                      <div key={cmp.id} onPointerDown={(event) => dragFile(event, cmp)} className="fl-rf-lineage-compare-card">
                        <div className="fl-rf-lineage-card-head">
                          <LineageThumb ctx={ctx} item={cmp} />
                          <MiddleEllipsis className="fl-rf-lineage-card-title" text={cmp.title}/>
                          <span className="fl-rf-lineage-cmp-badge">对照</span>
                        </div>
                        <div className="fl-rf-lineage-card-actions">
                          <button
                            type="button"
                            className="fl-rf-lineage-mini-btn"
                            onClick={() => onLocateItem(cmp.id)}
                          ><SearchIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
                            定位
                          </button>
                          {activeCenterId && activeCenterId !== cmp.id ? (
                            <button
                              type="button"
                              className="fl-rf-lineage-mini-btn"
                              onClick={() => {
                                onCreateRelation(activeCenterId, cmp.id, quickLinkKind);
                                onRemoveCompare(cmp.id);
                              }}
                              title={`从「${centerItem?.title ?? ''}」建立 ${quickLinkKind} 正式关系`}
                            ><LinkIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
                              建关系
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className="fl-rf-lineage-mini-btn is-danger"
                            onClick={() => onRemoveCompare(cmp.id)}
                          ><XIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
                            移除
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="fl-rf-dirpair-layout" data-testid="lineage-pairs-view">
            <aside className="fl-rf-dirpair-left">
              <div className="fl-rf-lineage-strip-title">跨目录配对</div>
              {pairGroups.length === 0 ? (
                <div className="fl-rf-lineage-empty">暂无跨目录文件配对关系</div>
              ) : (
                pairGroups.map((grp) => (
                  <button
                    key={grp.key}
                    type="button"
                    className={
                      activePairGroup?.key === grp.key
                        ? 'fl-rf-dirpair-group is-active'
                        : 'fl-rf-dirpair-group'
                    }
                    onClick={() => setSelectedPairKey(grp.key)}
                  >
                    <span className="fl-rf-dirpair-filenames"><FolderKanbanIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
                      <MiddleEllipsis className="fl-rf-relation-filename" text={grp.sourceDirLabel}/> → <MiddleEllipsis className="fl-rf-relation-filename" text={grp.targetDirLabel}/>
                    </span>
                    <span className="fl-rf-dirpair-count">{grp.pairs.length}</span>
                  </button>
                ))
              )}
            </aside>
            <div className="fl-rf-dirpair-right">
              {!activePairGroup ? (
                <div className="fl-rf-lineage-empty">
                  当不同目录中的文件卡片之间建立连线（引用 / 链接 / 衍生）后，这里会自动聚合目录对。
                </div>
              ) : (
                activePairGroup.pairs.map((pair) => {
                  const color = RELATION_KIND_COLORS[pair.kind];
                  return (
                    <div key={pair.relationId} className="fl-rf-dirpair-row">
                      <button
                        type="button"
                        className="fl-rf-dirpair-file"
                        onPointerDown={(event) => dragFile(event, items.get(pair.sourceId))}
                        onClick={() => onLocateItem(pair.sourceId)}
                        title="点击定位源文件"
                      >
                        <LineageThumb ctx={ctx} item={items.get(pair.sourceId)} />
                        <span className="fl-rf-lineage-card-title">{pair.sourceTitle}</span>
                      </button>
                      <span
                        className="fl-rf-dirpair-badge"
                        style={{ borderColor: color, color }}
                      >
                        {pair.label ? `${pair.kind} · ${pair.label}` : pair.kind}
                      </span>
                      <button
                        type="button"
                        className="fl-rf-dirpair-file"
                        onPointerDown={(event) => dragFile(event, items.get(pair.targetId))}
                        onClick={() => onLocateItem(pair.targetId)}
                        title="点击定位目标文件"
                      >
                        <LineageThumb ctx={ctx} item={items.get(pair.targetId)} />
                        <span className="fl-rf-lineage-card-title">{pair.targetTitle}</span>
                      </button>
                      <button
                        type="button"
                        className="fl-rf-lineage-mini-btn is-danger"
                        disabled={intelEdgeMeta?.has(pair.relationId)}
                        onClick={() => onRemoveRelation(pair.relationId)}
                        title="删除配对关系"
                      >
                        <XIcon size={14} />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
