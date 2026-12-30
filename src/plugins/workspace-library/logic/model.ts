import { isProjectArchiveArtifactName, isProjectArchiveVolumeFileName } from './archive';
import { mediaCategoryOf } from './media-formats';
import { matchQuery, type QueryNode } from './query';

export const categories = {
  image: '图片',
  video: '视频',
  audio: '音频',
  document: '文档',
  design: '设计',
  code: '代码',
  archive: '压缩包',
  other: '其他',
};
import type { Entry, Project, Library, Layer, Scan, Delta } from '../types';
export type * from '../types';
export const leaf = (p: string) => p.split(/[\\/]/).pop() || p;
export const folder = (p: string) => p.slice(0, Math.max(0, p.lastIndexOf('/'))) || '根目录';
export const join = (p: string, f: string) =>
  p.replace(/[\\/]$/, '') + (p.includes('\\') ? '\\' + f.replaceAll('/', '\\') : '/' + f);
export const tags = (s: string) => [
  ...new Set(
    s
      .split(/[,，、\n]/)
      .map((t) => t.trim())
      .filter(Boolean),
  ),
];
export const size = (n: number) => {
  const i = Math.min(4, Math.floor(Math.log(Math.max(1, n)) / Math.log(1024)));
  return (n / 1024 ** i).toFixed(i ? 1 : 0) + ' ' + ['B', 'KB', 'MB', 'GB', 'TB'][i];
};
export const total = (files: Entry[]) => files.reduce((a, f) => a + f.size, 0);
export const collator = new Intl.Collator('zh', { numeric: true, sensitivity: 'base' });
export const allTags = (p: Project) => [...new Set([...(p.ai?.tags ?? []), ...p.tags])];
export function layer(v?: Partial<Layer>): Layer {
  return {
    summary: typeof v?.summary === 'string' ? v.summary : '',
    projectType: typeof v?.projectType === 'string' ? v.projectType : '',
    tags: Array.isArray(v?.tags) ? v.tags.filter((t) => typeof t === 'string') : [],
  };
}
export function changes(before: Entry[], after: Entry[]) {
  const map = new Map(before.map((f) => [f.relPath, f]));
  let add = 0,
    mod = 0;
  for (const f of after) {
    const old = map.get(f.relPath);
    if (!old) add++;
    else if (old.size !== f.size || Math.floor(old.mtimeMs) !== Math.floor(f.mtimeMs)) mod++;
    map.delete(f.relPath);
  }
  return add || mod || map.size ? '新增 ' + add + ' · 修改 ' + mod + ' · 删除 ' + map.size : '';
}
export function merge(path: string, { files, meta }: Scan, old?: Project, check = false): Project {
  const conflicts = meta?.conflicts ?? [];
  if (conflicts.length) {
    const blocked = new Set(conflicts);
    files = files.filter((f) => !blocked.has(f.relPath));
  }
  const archive = meta?.archive?.mode === 'archived' ? meta.archive.archiveFileName : undefined;
  const artifacts = files.filter(
    (f) =>
      !f.relPath.includes('/') &&
      isProjectArchiveArtifactName(
        f.relPath,
        archive || meta?.restoredArchive?.archiveFileName || leaf(path) + '.zpaq',
      ),
  );
  let delta: Delta | undefined;
  if (archive) {
    const volumes = artifacts.filter((f) => isProjectArchiveVolumeFileName(f.relPath, archive));
    const numbers = volumes
      .filter((f) => f.relPath.toLowerCase() !== archive.toLowerCase())
      .map((f) => Number(f.relPath.match(/_(\d+)\.zpaq$/i)?.[1]))
      .sort((a, b) => a - b);
    const missing =
      (numbers.length > 0 && numbers.length !== volumes.length) ||
      volumes.length < Math.max(1, meta?.archive?.volumeCount ?? 1) ||
      numbers.some((n, i) => (i ? n !== numbers[i - 1] + 1 : n > 1));
    files = files.filter((f) => !artifacts.includes(f));
    const archived = new Map<string, Entry>();
    const tracked = new Map(meta?.archive?.extractedFiles?.map((f) => [f.relPath, f.fingerprint]));
    for (const g of meta?.groups ?? [])
      for (const f of g.files) {
        if (
          typeof f.relPath !== 'string' ||
          !f.relPath ||
          /^([\\/]|.*:)|(^|[\\/])\.\.([\\/]|$)/.test(f.relPath)
        )
          continue;
        archived.set(f.relPath, {
          relPath: f.relPath,
          size: f.size,
          mtimeMs: f.mtimeMs,
          sha256: f.sha256,
          thumbKey: f.thumbKey,
          thumbSupported: f.thumbSupported,
          cachedThumb: f.cachedThumb,
          offline: true,
        });
      }
    delta = { added: [], modified: [], clean: [], missing };
    const merged = new Map(archived);
    for (const f of files) {
      const orig = archived.get(f.relPath);
      const fingerprint = (v: Entry) => v.size + ':' + Math.floor(v.mtimeMs);
      if (!orig) delta.added.push(f);
      else if (fingerprint(f) === fingerprint(orig) || tracked.get(f.relPath) === fingerprint(f))
        delta.clean.push(f);
      else delta.modified.push(f);
      merged.set(
        f.relPath,
        orig && delta.clean.at(-1) === f ? { ...orig, ...f, offline: false } : f,
      );
    }
    files = [...merged.values()];
    if (meta?.archive?.sourceDisposal === 'keep') delta.removed = files.filter((f) => f.offline);
  }
  const integrity = meta?.catalogIntegrity;
  const warning = integrity ? 'FileLane 清单不完整：已列 ' + integrity.actualFileCount + ' 项' +
    (integrity.expectedFileCount != null ? '，归档记录 ' + integrity.expectedFileCount + ' 项' : '') :
    conflicts.length ? '疑似归档冲突 ' + conflicts.length + ' 项' : meta?.catalogOutOfSync
    ? '归档分卷外部变更，需重建清单'
    : delta?.missing
      ? '归档分卷缺失'
      : delta && (delta.added.length || delta.modified.length || delta.removed?.length)
        ? '新增 ' +
          delta.added.length +
          ' · 修改 ' +
          delta.modified.length +
          (delta.removed?.length ? ' · 删除 ' + delta.removed.length : '')
        : '';
  // A check does not reindex ordinary disk edits. But an incomplete catalog or its
  // verified replacement changes which archive rows the UI can safely present.
  if (old && check && !integrity && !old.catalogIntegrity)
    return {
      ...old,
      conflicts,
      delta,
      artifacts,
      hasFolioMeta: meta?.hasFolioMeta ?? old.hasFolioMeta,
      folioMigrated: meta?.folioMigrated ?? old.folioMigrated,
      catalogOutOfSync: meta?.catalogOutOfSync ?? false,
      catalogIntegrity: integrity,
      driftReason: meta?.driftReason,
      removedPaths: meta?.removedPaths ?? old.removedPaths,
      checked: warning || changes(old.files, files),
    };
  if (old) {
    const previous = new Map(old.files.map((f) => [f.relPath, f]));
    files = files.map((f) => {
      const before = previous.get(f.relPath);
      return before &&
        before.mtimeMs === f.mtimeMs &&
        before.size === f.size &&
        before.offline === f.offline &&
        before.thumbKey === f.thumbKey &&
        before.thumbSupported === f.thumbSupported &&
        before.cachedThumb === f.cachedThumb &&
        before.blob === f.blob
        ? before
        : f;
    });
    if (files.length === old.files.length && files.every((f, i) => f === old.files[i]))
      files = old.files;
  }
  const notes = meta?.annotations;
  const cover = old?.cover || notes?.cover || meta?.coverRelPath;
  const trace = meta?.aiLastTrace;
  const fileTags = Object.fromEntries(
    Object.entries(notes?.fileTags ?? {}).filter(
      ([, values]) => Array.isArray(values) && values.every((t) => typeof t === 'string'),
    ),
  );
  const searches = Array.isArray(notes?.searches)
    ? notes.searches.filter(
        (q) => q && [q.name, q.query, q.tag, q.category].every((v) => typeof v === 'string'),
      )
    : [];
  const ai = notes?.ai ?? meta?.layers?.ai;
  return {
    ...layer(notes ?? meta?.layers?.manual ?? meta),
    ai: ai ? layer(ai) : undefined,
    trace: typeof trace === 'string' ? trace : trace ? JSON.stringify(trace, null, 2) : undefined,
    manualCover: notes?.manualCover === true,
    fileTags,
    searches,
    ...old,
    path,
    name: leaf(path),
    files,
    archive,
    checked: warning,
    conflicts,
    restored: !!meta?.restoredArchive,
    archiveInfo:
      archive &&
      old?.archive === archive &&
      old.archiveInfo?.verifiedAt &&
      old.archiveInfo?.versions === meta?.archive?.versions &&
      old.archiveInfo?.archiveBytes === meta?.archive?.archiveBytes &&
      !changes(old.artifacts ?? [], artifacts)
        ? {
            ...meta!.archive!,
            verifiedAt: Math.max(old.archiveInfo.verifiedAt, meta?.archive?.verifiedAt ?? 0),
          }
        : meta?.archive,
    artifacts,
    delta,
    hasFolioMeta: meta?.hasFolioMeta ?? old?.hasFolioMeta,
    folioMigrated: meta?.folioMigrated ?? old?.folioMigrated,
    catalogOutOfSync: !!integrity || (meta?.catalogOutOfSync ?? false),
    catalogIntegrity: integrity,
    driftReason: meta?.driftReason,
    removedPaths: meta?.removedPaths ?? old?.removedPaths,
    markedRemove: old?.markedRemove?.filter((rel) => files.some((f) => f.relPath === rel)),
    originalCover: meta?.coverRelPath,
    coverFile: meta?.coverThumbFile,
    scanned: Date.now(),
    cover:
      files.find((f) => f.relPath === cover)?.relPath ??
      files.find((f) => mediaCategoryOf(f.relPath) === 'image')?.relPath ??
      '',
  };
}
export function matches(p: Project, q: QueryNode) {
  return matchQuery(q, {
    filename: [p.name, ...p.files.map((f) => leaf(f.relPath))],
    folder_path: p.path,
    tags: allTags(p),
    description: [p.summary, p.ai?.summary ?? ''],
    metadata_text: [p.projectType, p.ai?.projectType ?? ''],
  });
}
export function webLibrary(input: File[], name: string, previous: Library[]) {
  const root = input[0]?.webkitRelativePath.split('/')[0];
  if (!root) throw Error('未读取到目录');
  const path = 'web://' + root,
    groups = new Map<string, Entry[]>();
  for (const blob of input) {
    const [, project, ...parts] = blob.webkitRelativePath.split('/');
    if (
      !parts.length ||
      [project, ...parts.slice(0, -1)].some(
        (s) => s.startsWith('.') || /^(node_modules|__pycache__)$/i.test(s),
      ) ||
      /^(~\$|thumbs\.db$|desktop\.ini$|\.ds_store$)|\.tmp$/i.test(blob.name)
    )
      continue;
    if (!groups.has(project)) groups.set(project, []);
    groups
      .get(project)!
      .push({ relPath: parts.join('/'), size: blob.size, mtimeMs: blob.lastModified, blob });
  }
  const old = previous.find((l) => l.path === path);
  return {
    name: name || old?.name || root,
    path,
    web: true,
    projects: [...groups].map(([n, files]) =>
      merge(
        join(path, n),
        { files },
        old?.projects.find((p) => p.name === n),
      ),
    ),
  };
}

export function directoryListing(entries: Entry[], relative: string) {
  const prefix = relative ? relative + '/' : '';
  const files: Entry[] = [];
  const folders = new Map<string, { count: number; bytes: number; offline: boolean }>();
  for (const entry of entries) {
    if (!entry.relPath.startsWith(prefix)) continue;
    const rest = entry.relPath.slice(prefix.length);
    const end = rest.indexOf('/');
    if (end === -1) {
      files.push(entry);
      continue;
    }
    const name = rest.slice(0, end);
    const info = folders.get(name) ?? { count: 0, bytes: 0, offline: true };
    info.count++;
    info.bytes += entry.size;
    info.offline = info.offline && !!entry.offline;
    folders.set(name, info);
  }
  return { files, folders: [...folders].sort(([a], [b]) => collator.compare(a, b)) };
}
