import type {IntelligenceSnapshot,MaterialSummary,WorkStage} from '@shared/domain';
import type {FileStatusInfo,MaterialTrackRowData,StageColumnData,TrackStageFile} from '../types';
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

