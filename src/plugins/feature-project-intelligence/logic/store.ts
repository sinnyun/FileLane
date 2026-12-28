import type {
  FolderRule,
  IntelligenceSnapshot,
  MaterialSummary,
  ProjectIntelligenceConfig,
  SequenceAtlasGroup,
  WorkStage,
} from '@shared/domain';
import {
  POLICY_LABELS,
  WORK_STAGE_LABELS,
  type CanvasDisplayMode,
  type DeliveryModalTarget,
  type FileStatusInfo,
  type FolderFoldView,
  type MaterialTrackRowData,
  type RuleModalTarget,
  type StageColumnData,
  type TrackStageFile,
  type VersionPeekTarget,
} from '../types';

export function createEmptyIntelligenceConfig(): ProjectIntelligenceConfig {
  return {
    version: 1,
    folderRules: [],
    overrides: {
      confirmedEdges: [],
      rejectedEdges: [],
      materialAliases: {},
      fileMaterials: {},
      ignoredMaterials: [],
      dismissedBranches: [],
    },
    deliveries: [],
  };
}

export function normalizePath(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/\/+$/, '');
}

export function toProjectRelPath(rootPath: string | null, absPath: string): string {
  if (!rootPath) {
    return normalizePath(absPath);
  }
  const root = normalizePath(rootPath);
  const full = normalizePath(absPath);
  const rootLower = root.toLowerCase();
  const fullLower = full.toLowerCase();
  if (fullLower === rootLower) {
    return '';
  }
  if (fullLower.startsWith(`${rootLower}/`)) {
    return full.slice(root.length + 1);
  }
  return full;
}

const statusBySnapshot = new WeakMap<IntelligenceSnapshot, Map<string, FileStatusInfo>>();

/** Use the same file identity in folders, references and tracks. Backups usually have no inferred material. */
export function fileStatuses(snapshot: IntelligenceSnapshot) {
  const cached = statusBySnapshot.get(snapshot);
  if (cached) return cached;
  const statuses = new Map<string, FileStatusInfo>();
  for (const { relPath, stage, delivered, needsReview, materials } of snapshot.files) {
    statuses.set(relPath, { relPath, stage, delivered, needsReview, materials: [...materials] });
  }
  for (const material of snapshot.materials) {
    for (const rel of material.fileRelPaths) {
      const status = statuses.get(rel);
      if (status && !status.materials.includes(material.name)) status.materials.push(material.name);
    }
  }
  for (const folder of snapshot.folderFolds) {
    for (const group of folder.foldedGroups) {
      const primary = statuses.get(group.primaryRelPath);
      if (!primary) continue;
      for (const rel of group.hiddenRelPaths) {
        const member = statuses.get(rel);
        if (member && !member.materials.length) member.materials = primary.materials;
      }
    }
  }
  statusBySnapshot.set(snapshot, statuses);
  return statuses;
}

/**
 * Compute per-folder folding, atlas grouping, role badge metadata, and file status
 * lookup from the current backend IntelligenceSnapshot.
 */
const groupCache = new WeakMap<IntelligenceSnapshot,Map<string, {members:string[];label:string}>>();
export function fileGroups(snapshot: IntelligenceSnapshot, folder: IntelligenceSnapshot['folderFolds'][number]) {
  let groups = groupCache.get(snapshot);
  if (!groups) {
    groups = new Map();
    const versions = new Set(snapshot.edges.filter(e=>e.kind==='version').map(e=>e.sourceRelPath));
    const backups = new Set(snapshot.files.filter(f=>f.isBackup).map(f=>f.relPath));
    for(const f of snapshot.folderFolds) {
      for(const {primaryRelPath: primary,hiddenRelPaths} of f.foldedGroups) {
        const members = [...new Set([...(groups.get(primary)?.members??[]),...hiddenRelPaths])].filter(m=>m!==primary);
        groups.set(primary,{members,label:members.every(m=>versions.has(m)&&!backups.has(m))?'版本':'相关文件'});
      }
      for(const atlas of f.atlasGroups) {
        const primary=atlas.coverRelPath;
        const members=[...new Set([...atlas.memberRelPaths,...(groups.get(primary)?.members??[])])].filter(m=>m!==primary);
        groups.set(primary,{members,label:'图集'});
      }
    }
    groupCache.set(snapshot,groups);
  }
  const keys=new Set([...folder.foldedGroups.map(g=>g.primaryRelPath),...folder.atlasGroups.map(g=>g.coverRelPath)]);
  return new Map([...keys].map(k=>[k,groups!.get(k)!]));
}

export function computeFolderView(
  snapshot: IntelligenceSnapshot | null,
  folderAbsPath: string | null,
  foldMode: boolean,
  expandedFoldKeys: ReadonlySet<string>,
  activeMaterialLens: string | null = null,
  separateMembers: ReadonlySet<string> = new Set(),
  inspectedRelPath: string | null = null,
): FolderFoldView | null {
  if (!snapshot || !folderAbsPath) {
    return null;
  }
  const folderRelPath = toProjectRelPath(snapshot.rootPath, folderAbsPath);
  const folderRelLower = folderRelPath.toLowerCase();
  const foldSummary = snapshot.folderFolds.find(
    (f) => f.folderRelPath.toLowerCase() === folderRelLower,
  );
  if (!foldSummary) {
    return null;
  }

  const foldHiddenByPrimary = new Map<string, string[]>();
  const atlasByCover = new Map<string, SequenceAtlasGroup>();
  const hiddenRelPaths = new Set<string>();

  for (const grp of foldSummary.foldedGroups) {
    foldHiddenByPrimary.set(grp.primaryRelPath, grp.hiddenRelPaths);
    if (foldMode && !expandedFoldKeys.has(grp.primaryRelPath)) {
      for (const rel of grp.hiddenRelPaths) {
        if (!separateMembers.has(rel)) hiddenRelPaths.add(rel);
      }
    }
  }

  for (const atlas of foldSummary.atlasGroups) {
    atlasByCover.set(atlas.coverRelPath, atlas);
    if (foldMode && !expandedFoldKeys.has(atlas.coverRelPath)) {
      for (const rel of atlas.memberRelPaths) {
        if (rel !== atlas.coverRelPath && !separateMembers.has(rel)) {
          hiddenRelPaths.add(rel);
        }
      }
    }
  }

  const fileStatusByRelPath = new Map<string, FileStatusInfo>();
  const lensMatchedRelPaths = new Set<string>();
  const lensNames = new Set<string>();
  if (activeMaterialLens) {
    lensNames.add(activeMaterialLens);
    const mat = snapshot.materials.find((m) => m.name === activeMaterialLens);
    if (mat) {
      for (const sub of mat.subMaterials) {
        lensNames.add(sub);
      }
    }
  }
  const statuses = fileStatuses(snapshot);
  for (const file of snapshot.files) {
    if (file.folderRelPath.toLowerCase() === folderRelLower) {
      const status = statuses.get(file.relPath)!;
      fileStatusByRelPath.set(file.relPath, status);
      if (lensNames.size > 0 && status.materials.some((m) => lensNames.has(m))) {
        lensMatchedRelPaths.add(file.relPath);
      }
    }
  }

  let crossDirPairCount = 0;
  for (const pair of snapshot.directoryPairs) {
    if (
      pair.sourceFolder.toLowerCase() === folderRelLower ||
      pair.targetFolder.toLowerCase() === folderRelLower
    ) {
      crossDirPairCount += pair.count;
    }
  }

  return {
    folderRelPath: foldSummary.folderRelPath,
    stage: foldSummary.stage,
    policy: foldSummary.policy,
    stageLabel: WORK_STAGE_LABELS[foldSummary.stage] ?? foldSummary.stage,
    policyLabel: POLICY_LABELS[foldSummary.policy] ?? foldSummary.policy,
    totalCount: foldSummary.totalCount,
    visibleCount: Math.max(0, foldSummary.totalCount - hiddenRelPaths.size),
    hiddenCount: hiddenRelPaths.size,
    hiddenRelPaths,
    groups: fileGroups(snapshot,foldSummary),
    foldHiddenByPrimary,
    atlasByCover,
    fileStatusByRelPath,
    activeMaterialLens,
    inspectedRelPath,
    lensMatchedRelPaths,
    crossDirPairCount,
  };
}

export function upsertFolderRule(rules: readonly FolderRule[], nextRule: FolderRule): FolderRule[] {
  const key = normalizePath(nextRule.pattern).toLowerCase();
  const filtered = rules.filter((r) => normalizePath(r.pattern).toLowerCase() !== key);
  return [...filtered, nextRule];
}

export function removeFolderRule(rules: readonly FolderRule[], pattern: string): FolderRule[] {
  const key = normalizePath(pattern).toLowerCase();
  return rules.filter((r) => normalizePath(r.pattern).toLowerCase() !== key);
}

function createEmptyStageBuckets(): Record<WorkStage, TrackStageFile[]> {
  return {
    reference: [],
    client: [],
    '3d': [],
    render: [],
    design: [],
    proposal: [],
    production: [],
    order: [],
    archive: [],
    other: [],
  };
}

/**
 * Group a material's files (and optionally its sub-material branches) into stage
 * columns for the canvas-level Material Track Board.
 */
export function groupMaterialStageFiles(
  snapshot: IntelligenceSnapshot,
  material: MaterialSummary,
  foldMode: boolean,
): { summary: MaterialTrackRowData; branches: MaterialTrackRowData[] } {
  const fileByRel = new Map(snapshot.files.map((f) => [f.relPath, f]));
  const hiddenSet = new Set<string>();
  const foldedByPrimary = new Map<string, string[]>();

  for (const ff of snapshot.folderFolds) {
    for (const [primary,group] of fileGroups(snapshot,ff)) {
      foldedByPrimary.set(primary,group.members);
      if(foldMode)for(const member of group.members)hiddenSet.add(member);
    }
  }

  const toRow = (
    key: string,
    label: string,
    relPaths: readonly string[],
    isBranch: boolean,
  ): MaterialTrackRowData => {
    const filesByStage = createEmptyStageBuckets();
    const seen = new Set<string>();
    for (const rel of relPaths) {
      if (seen.has(rel)) {
        continue;
      }
      seen.add(rel);
      const f = fileByRel.get(rel);
      if (!f || f.isBackup) {
        continue;
      }
      if (foldMode && hiddenSet.has(rel)) {
        continue;
      }
      const bucketStage: WorkStage = f.stage === '3d' ? 'design' : f.stage === 'render' ? 'proposal' : f.stage;
      filesByStage[bucketStage].push({
        id: f.id,
        relPath: f.relPath,
        folderRelPath: f.folderRelPath,
        name: f.name,
        ext: f.ext,
        size: f.size,
        mtimeMs: f.mtimeMs,
        stage: f.stage,
        delivered: f.delivered,
        needsReview: f.needsReview,
        isPackage: f.isPackage,
        foldedCount: foldedByPrimary.get(f.relPath)?.length ?? 0,
        foldedRelPaths: foldedByPrimary.get(f.relPath) ?? [],
        materials: f.materials,
      });
    }
    for (const list of Object.values(filesByStage)) {
      list.sort((a, b) => b.mtimeMs - a.mtimeMs);
    }
    return { key, label, isBranch, filesByStage };
  };

  const summary = toRow(material.name, material.name, material.fileRelPaths, false);
  const branches =
    material.branches.length > 1
      ? material.branches.map((br) => toRow(`${material.name}::${br.name}`, br.name, br.fileRelPaths, true))
      : [];

  return { summary, branches };
}

const SWIMLANE_STAGE_DEFS: ReadonlyArray<{
  stage: WorkStage;
  num: string;
  label: string;
  accent: string;
}> = [
  { stage: 'client', num: '00', label: '客户资料', accent: '#fbbf24' },
  { stage: 'design', num: '01', label: '设计', accent: '#0284c7' },
  { stage: 'proposal', num: '02', label: '审阅导图', accent: '#0d9488' },
  { stage: 'production', num: '03', label: '制作', accent: '#7c3aed' },
  { stage: 'order', num: '04', label: '下单', accent: '#16a34a' },
  { stage: 'other', num: '—', label: '未分阶段', accent: '#8b95a5' },
];

/**
 * Bucket analyzed project files directly into canonical swimlane stage columns
 * (matching the original stage-column layout; materials act as highlight filters).
 */
export function buildStageTrackColumns(
  snapshot: IntelligenceSnapshot,
  foldMode: boolean,
  expanded: ReadonlySet<string> = new Set(),
  separateMembers: ReadonlySet<string> = new Set(),
): StageColumnData[] {
  const hiddenSet = new Set<string>();
  const foldedByPrimary = new Map<string, string[]>();

  const labels = new Map<string,string>();
  for (const folder of snapshot.folderFolds) {
    for (const [primary, group] of fileGroups(snapshot,folder)) {
      foldedByPrimary.set(primary,group.members);
      labels.set(primary,group.label);
      if (foldMode && !expanded.has(primary)) {
        for (const member of group.members) if (!separateMembers.has(member)) hiddenSet.add(member);
      }
    }
  }

  const statuses = fileStatuses(snapshot);
  const buckets = new Map<WorkStage, TrackStageFile[]>();
  for (const def of SWIMLANE_STAGE_DEFS) {
    buckets.set(def.stage, []);
  }

  for (const f of snapshot.files) {
    if (f.isNoise || f.policy === 'ignore') {
      continue;
    }
    if (hiddenSet.has(f.relPath) && !separateMembers.has(f.relPath)) {
      continue;
    }
    let bucketStage: WorkStage;
    if (f.stage === '3d' || f.stage === 'design') {
      bucketStage = 'design';
    } else if (f.stage === 'render' || f.stage === 'proposal') {
      bucketStage = 'proposal';
    } else if (f.stage === 'client') {
      bucketStage = 'client';
    } else if (f.stage === 'production') {
      bucketStage = 'production';
    } else if (f.stage === 'order') {
      bucketStage = 'order';
    } else {
      bucketStage = 'other';
    }

    const foldedRelPaths = foldedByPrimary.get(f.relPath) ?? [];
    buckets.get(bucketStage)!.push({
      id: f.id,
      relPath: f.relPath,
      folderRelPath: f.folderRelPath,
      name: f.name,
      ext: f.ext,
      size: f.size,
      mtimeMs: f.mtimeMs,
      stage: f.stage,
      delivered: f.delivered,
      needsReview: f.needsReview,
      isPackage: f.isPackage,
      groupLabel: labels.get(f.relPath),
      foldedCount: foldedRelPaths.length,
      foldedRelPaths,
      materials: statuses.get(f.relPath)!.materials,
    });
  }

  for (const list of buckets.values()) {
    list.sort((a, b) => b.mtimeMs - a.mtimeMs);
  }

  const hasCoreFiles =
    (buckets.get('design')?.length ?? 0) > 0 ||
    (buckets.get('production')?.length ?? 0) > 0 ||
    (buckets.get('order')?.length ?? 0) > 0;

  if (hasCoreFiles) {
    return SWIMLANE_STAGE_DEFS.filter((def) => {
      const count = buckets.get(def.stage)?.length ?? 0;
      if (def.stage === 'design' || def.stage === 'production' || def.stage === 'order') {
        return true;
      }
      return count > 0;
    }).map((def) => ({
      ...def,
      files: buckets.get(def.stage)!,
    }));
  }

  const nonEmpty = SWIMLANE_STAGE_DEFS.filter((def) => (buckets.get(def.stage)?.length ?? 0) > 0);
  const chosen =
    nonEmpty.length > 0
      ? nonEmpty
      : SWIMLANE_STAGE_DEFS.filter(
          (def) => def.stage === 'design' || def.stage === 'production' || def.stage === 'order',
        );
  return chosen.map((def) => ({
    ...def,
    files: buckets.get(def.stage)!,
  }));
}

export interface IntelligenceStore {
  snapshot: IntelligenceSnapshot | null;
  analyzing: boolean;
  config: ProjectIntelligenceConfig;
  defaultRules: FolderRule[];
  foldMode: boolean;
  canvasDisplayMode: CanvasDisplayMode;
  expandedFoldKeys: Set<string>;
  separateMembers: Set<string>;
  activeMaterialLens: string | null;
  inspectedFileRelPath: string | null;
  ruleModalTarget: RuleModalTarget | null;
  deliveryModalTarget: DeliveryModalTarget | null;
  versionPeekTarget: VersionPeekTarget | null;
  revision: number;
  listeners: Set<() => void>;
  notify(): void;
}

export function createIntelligenceStore(): IntelligenceStore {
  let projectKey: string | null = null;
  const store: IntelligenceStore = {
    snapshot: null,
    analyzing: false,
    config: createEmptyIntelligenceConfig(),
    defaultRules: [],
    foldMode: true,
    canvasDisplayMode: 'spatial',
    expandedFoldKeys: new Set(),
    separateMembers: new Set(),
    activeMaterialLens: null,
    inspectedFileRelPath: null,
    ruleModalTarget: null,
    deliveryModalTarget: null,
    versionPeekTarget: null,
    revision: 0,
    listeners: new Set(),
    notify() {
      const root = store.snapshot ? normalizePath(store.snapshot.rootPath).toLowerCase() : null;
      if (root !== null) {
        if (projectKey !== null && projectKey !== root) {
          store.expandedFoldKeys = new Set();
          store.separateMembers = new Set();
          store.versionPeekTarget = null;
          store.activeMaterialLens = null;
          store.inspectedFileRelPath = null;
        }
        projectKey = root;
      }
      store.revision += 1;
      for (const listener of store.listeners) {
        listener();
      }
    },
  };
  return store;
}
