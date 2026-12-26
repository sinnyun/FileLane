import type {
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

/**
 * Compute per-folder folding, atlas grouping, role badge metadata, and file status
 * lookup from the current backend IntelligenceSnapshot.
 */
export function computeFolderView(
  snapshot: IntelligenceSnapshot | null,
  folderAbsPath: string | null,
  foldMode: boolean,
  expandedFoldKeys: ReadonlySet<string>,
  activeMaterialLens: string | null = null,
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
        hiddenRelPaths.add(rel);
      }
    }
  }

  for (const atlas of foldSummary.atlasGroups) {
    atlasByCover.set(atlas.coverRelPath, atlas);
    if (foldMode && !expandedFoldKeys.has(atlas.coverRelPath)) {
      for (const rel of atlas.memberRelPaths) {
        if (rel !== atlas.coverRelPath) {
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
  for (const file of snapshot.files) {
    if (file.folderRelPath.toLowerCase() === folderRelLower) {
      fileStatusByRelPath.set(file.relPath, {
        relPath: file.relPath,
        delivered: file.delivered,
        needsReview: file.needsReview,
        materials: file.materials,
      });
      if (lensNames.size > 0 && file.materials.some((m) => lensNames.has(m))) {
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
    visibleCount: foldSummary.visibleCount,
    hiddenCount: hiddenRelPaths.size,
    hiddenRelPaths,
    foldHiddenByPrimary,
    atlasByCover,
    fileStatusByRelPath,
    activeMaterialLens,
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
  config: ProjectIntelligenceConfig;
  defaultRules: FolderRule[];
  foldMode: boolean;
  expandedFoldKeys: Set<string>;
  activeMaterialLens: string | null;
  inspectedFileRelPath: string | null;
  ruleModalTarget: RuleModalTarget | null;
  deliveryModalTarget: DeliveryModalTarget | null;
  revision: number;
  listeners: Set<() => void>;
  notify(): void;
}

export function createIntelligenceStore(): IntelligenceStore {
  const store: IntelligenceStore = {
    snapshot: null,
    config: createEmptyIntelligenceConfig(),
    defaultRules: [],
    foldMode: true,
    expandedFoldKeys: new Set(),
    activeMaterialLens: null,
    inspectedFileRelPath: null,
    ruleModalTarget: null,
    deliveryModalTarget: null,
    revision: 0,
    listeners: new Set(),
    notify() {
      store.revision += 1;
      for (const listener of store.listeners) {
        listener();
      }
    },
  };
  return store;
}
