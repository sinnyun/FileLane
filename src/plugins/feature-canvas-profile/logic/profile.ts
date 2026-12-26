import type { CanvasItem, CanvasItemKind, CanvasRelationKind, Point2D, Size2D } from '@shared/domain';

const DEFAULT_EMPTY_FOLDER_SIZE: Size2D = { width: 200, height: 100 };

export type InteractionProfileId = 'spatial' | 'mindmap' | 'workflow' | 'relation';

export interface InteractionProfile {
  readonly id: InteractionProfileId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly defaultRelationKind: CanvasRelationKind;
  /** When set, overrides per-kind edge routing; `null` lets smart routing pick per relation kind. */
  readonly edgeRoutingOverride: 'smart' | 'smartStep' | 'smoothstep' | 'orthogonal' | null;
  readonly smartRoutingDefault: boolean;
  readonly showEdgesDefault: boolean;
  readonly wireDropMenuEnabled: boolean;
  readonly snapHint: 'free' | 'branch' | 'grid' | 'lineage';
  readonly recommendedKinds: readonly CanvasItemKind[];
}

export const INTERACTION_PROFILES: readonly InteractionProfile[] = [
  {
    id: 'spatial',
    label: '自由空间',
    shortLabel: '空间',
    description: '超文本与素材整理：自由摆放、平滑曲线、连线释放快速建卡',
    defaultRelationKind: 'link',
    edgeRoutingOverride: null,
    smartRoutingDefault: true,
    showEdgesDefault: true,
    wireDropMenuEnabled: true,
    snapHint: 'free',
    recommendedKinds: ['note', 'folder', 'image', 'file', 'group', 'archive'],
  },
  {
    id: 'mindmap',
    label: '思维导图',
    shortLabel: '导图',
    description: '分支结构：平滑阶梯连线、默认包含关系、优先新建分支笔记与文件夹',
    defaultRelationKind: 'contains',
    edgeRoutingOverride: 'smoothstep',
    smartRoutingDefault: false,
    showEdgesDefault: true,
    wireDropMenuEnabled: true,
    snapHint: 'branch',
    recommendedKinds: ['note', 'folder', 'group', 'file', 'image', 'archive'],
  },
  {
    id: 'workflow',
    label: '流程编排',
    shortLabel: '流程',
    description: '正交避障：默认衍生关系、拖拽释放按流程节点候选新建',
    defaultRelationKind: 'derived',
    edgeRoutingOverride: 'orthogonal',
    smartRoutingDefault: true,
    showEdgesDefault: true,
    wireDropMenuEnabled: true,
    snapHint: 'grid',
    recommendedKinds: ['note', 'file', 'folder', 'image', 'archive', 'group'],
  },
  {
    id: 'relation',
    label: '关系图谱',
    shortLabel: '关系',
    description: '强调引用与血缘：默认引用关系、智能折线避障、高亮上下游链路',
    defaultRelationKind: 'reference',
    edgeRoutingOverride: 'smartStep',
    smartRoutingDefault: true,
    showEdgesDefault: true,
    wireDropMenuEnabled: true,
    snapHint: 'lineage',
    recommendedKinds: ['note', 'image', 'file', 'folder', 'archive', 'group'],
  },
];

export const PROFILE_STORAGE_KEY = 'filelane.canvas.profile';

export function getInteractionProfile(id: string | null | undefined): InteractionProfile {
  return (
    INTERACTION_PROFILES.find((p) => p.id === id) ?? INTERACTION_PROFILES[0]!
  );
}

export function loadSavedProfileId(): InteractionProfileId {
  if (typeof window === 'undefined') {
    return 'spatial';
  }
  try {
    const raw = window.localStorage.getItem(PROFILE_STORAGE_KEY);
    if (raw === 'spatial' || raw === 'mindmap' || raw === 'workflow' || raw === 'relation') {
      return raw;
    }
  } catch {
    // Ignore storage access errors in sandboxed/private contexts.
  }
  return 'spatial';
}

export function saveProfileId(id: InteractionProfileId): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(PROFILE_STORAGE_KEY, id);
  } catch {
    // Ignore storage access errors.
  }
}

export interface WireDropCandidate {
  readonly kind: CanvasItemKind;
  readonly label: string;
  readonly description: string;
  readonly defaultTitle: string;
  readonly size: Size2D;
  readonly recommended: boolean;
}

const CANDIDATE_DEFS: Readonly<
  Record<CanvasItemKind, Omit<WireDropCandidate, 'kind' | 'recommended'>>
> = {
  note: {
    label: '笔记卡片',
    description: '记录想法、摘要或流程说明',
    defaultTitle: '新笔记',
    size: { width: 220, height: 120 },
  },
  folder: {
    label: '文件夹卡片',
    description: '智能分档目录容器（自动适应内容大小）',
    defaultTitle: '新文件夹',
    size: DEFAULT_EMPTY_FOLDER_SIZE,
  },
  file: {
    label: '文件占位',
    description: '关联文档或外部素材引用',
    defaultTitle: '未命名文件',
    size: { width: 196, height: 84 },
  },
  image: {
    label: '图片卡片',
    description: '视觉素材或参考图占位',
    defaultTitle: '新图片',
    size: { width: 200, height: 148 },
  },
  archive: {
    label: '压缩包卡片',
    description: '打包素材或交付归档节点',
    defaultTitle: '归档包.zip',
    size: { width: 200, height: 96 },
  },
  group: {
    label: '自由分组',
    description: '可视化整理多个相关节点',
    defaultTitle: '新分组',
    size: { width: 320, height: 220 },
  },
};

export function getWireDropCandidates(
  profile: InteractionProfile,
  query = '',
): WireDropCandidate[] {
  const q = query.trim().toLowerCase();
  const recommendedSet = new Set(profile.recommendedKinds);
  const orderedKinds = [
    ...profile.recommendedKinds,
    ...((Object.keys(CANDIDATE_DEFS) as CanvasItemKind[]).filter(
      (k) => !recommendedSet.has(k),
    )),
  ];

  const all = orderedKinds.map<WireDropCandidate>((kind, idx) => ({
    kind,
    ...CANDIDATE_DEFS[kind],
    recommended: idx < 3,
  }));

  if (!q) {
    return all;
  }
  return all.filter(
    (c) =>
      c.label.toLowerCase().includes(q) ||
      c.kind.toLowerCase().includes(q) ||
      c.description.toLowerCase().includes(q),
  );
}

let wireNodeCounter = 0;

export function buildWireDroppedItem(
  candidate: WireDropCandidate,
  flowPos: Point2D,
  zIndex: number,
  options?: { now?: number; counter?: number },
): CanvasItem {
  wireNodeCounter += 1;
  const now = options?.now ?? Date.now();
  const counter = options?.counter ?? wireNodeCounter;
  const isFolder = candidate.kind === 'folder';

  return {
    id: `${candidate.kind}-${now}-${counter}`,
    kind: candidate.kind,
    title: candidate.defaultTitle,
    sourcePath: null,
    archiveSource: null,
    mimeType: candidate.kind === 'note' ? 'text/markdown' : null,
    position: {
      x: Math.round(flowPos.x - candidate.size.width / 2),
      y: Math.round(flowPos.y - candidate.size.height / 2),
    },
    size: { ...candidate.size },
    rotation: 0,
    zIndex: Math.max(1, zIndex),
    parentGroupId: null,
    displayUrl: null,
    loadedLod: 'lod0',
    metadata: {
      manual: true,
      ...(isFolder ? { sizePolicy: 'auto' } : {}),
      ...(candidate.kind === 'note' ? { content: '' } : {}),
    },
  };
}
