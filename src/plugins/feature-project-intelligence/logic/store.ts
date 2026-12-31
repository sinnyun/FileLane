import { createEmptyIntelligenceConfig } from '@shared/domain';
export { createEmptyIntelligenceConfig } from '@shared/domain';
import type {
  FoldCategory,
  FolderRule,
  IntelligenceSnapshot,
  ProjectIntelligenceConfig,
  SequenceAtlasGroup,
} from '@shared/domain';
import {
  POLICY_LABELS,
  WORK_STAGE_LABELS,
  type DeliveryModalTarget,
  type FileStatusInfo,
  type FolderFoldView,
  type RuleModalTarget,
  type VersionPeekTarget,
} from '../types';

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

/** Use the same file identity in folders and references. Backups usually have no inferred material. */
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

export const allFoldCategories: readonly FoldCategory[] = ['version', 'backup', 'related', 'atlas'];

// Classify members separately because one primary can have both revisions and backups.
const foldCache = new WeakMap<IntelligenceSnapshot, {
  categories: readonly FoldCategory[];
  members: Map<string, Set<string>>;
}>();

export function foldCandidates(snapshot: IntelligenceSnapshot, categories = allFoldCategories) {
  const cached = foldCache.get(snapshot);
  if (cached?.categories === categories) return cached.members;
  const members = new Map<string, Set<string>>();
  const versions = new Set(snapshot.edges.filter(e => e.kind === 'version').map(e => e.sourceRelPath));
  const backups = new Set(snapshot.files.filter(f => f.isBackup).map(f => f.relPath));
  function add(primary: string, path: string, category: FoldCategory) {
    if (primary === path || !categories.includes(category)) return;
    if (!members.has(primary)) members.set(primary, new Set());
    members.get(primary)!.add(path);
  }
  for (const folder of snapshot.folderFolds) {
    for (const group of folder.foldedGroups) {
      for (const path of group.hiddenRelPaths) {
        add(group.primaryRelPath, path, backups.has(path) ? 'backup' : versions.has(path) ? 'version' : 'related');
      }
    }
    for (const atlas of folder.atlasGroups) {
      for (const path of atlas.memberRelPaths) add(atlas.coverRelPath, path, 'atlas');
    }
  }
  foldCache.set(snapshot, { categories, members });
  return members;
}

export function computeFolderView(
  snapshot: IntelligenceSnapshot | null,
  folderAbsPath: string | null,
  foldMode: boolean,
  expandedFoldKeys: ReadonlySet<string>,
  activeMaterialLens: string | null = null,
  separateMembers: ReadonlySet<string> = new Set(),
  inspectedRelPath: string | null = null,
  categories = allFoldCategories,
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

  const groups = fileGroups(snapshot, foldSummary);
  for (const grp of foldSummary.foldedGroups) {
    foldHiddenByPrimary.set(grp.primaryRelPath, grp.hiddenRelPaths);
  }
  for (const atlas of foldSummary.atlasGroups) {
    atlasByCover.set(atlas.coverRelPath, atlas);
  }
  if (foldMode) {
    const candidates = foldCandidates(snapshot, categories);
    for (const primary of groups.keys()) {
      if (expandedFoldKeys.has(primary)) continue;
      for (const rel of candidates.get(primary) ?? []) {
        if (!separateMembers.has(rel)) hiddenRelPaths.add(rel);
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
    groups,
    foldHiddenByPrimary,
    separateMembers,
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

export interface IntelligenceStore {
  snapshot: IntelligenceSnapshot | null;
  analyzing: boolean;
  config: ProjectIntelligenceConfig;
  defaultRules: FolderRule[];
  foldMode: boolean;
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
