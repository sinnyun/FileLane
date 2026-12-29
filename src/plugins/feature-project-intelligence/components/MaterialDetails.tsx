import { ArrowDownIcon, FileIcon, FileTextIcon, PinIcon, PinOffIcon, PlusIcon, UndoIcon, XIcon } from '@shared/icons';
import { useMemo, useState } from 'react';
import type { IntelligenceSnapshot } from '@shared/domain';
import type { ProjectIntelligenceApi } from '../types';

export function MaterialDetails({
  api,
  snapshot,
  bottom = false,
}: {
  api: ProjectIntelligenceApi;
  snapshot: IntelligenceSnapshot;
  bottom?: boolean;
}) {
  const viewKey = JSON.stringify([
    'filelane.material-view.v1',
    snapshot.rootPath,
    bottom ? 'bottom' : 'sidebar',
  ]);
  const [initial] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(viewKey) ?? 'null');
      return {
        fixed: typeof saved?.fixed === 'string' ? (saved.fixed as string) : null,
        review: saved?.review === true,
        sorted: saved?.sorted === true,
      };
    } catch {
      return { fixed: null, review: false, sorted: false };
    }
  });
  const [fixed, setFixed] = useState<string | null>(initial.fixed);
  const activeMaterialFilter = fixed ?? api.getActiveMaterialLens();
  const [appendPath, setAppendPath] = useState('');
  const [review, setReview] = useState(initial.review);
  const [sorted, setSorted] = useState(initial.sorted);
  const [open, setOpen] = useState(bottom);
  const saveView = (patch: Partial<typeof initial>) => {
    if (!snapshot.rootPath) return;
    try {
      localStorage.setItem(viewKey, JSON.stringify({ fixed, review, sorted, ...patch }));
    } catch {
      /* Keep the view usable when local preferences are unavailable. */
    }
  };
  const analyzing = api.isAnalyzing();
  const records = api.getConfig().deliveries;
  const details = useMemo(() => {
    if (!activeMaterialFilter) return null;
    const files = snapshot.files.filter((f) => f.materials.includes(activeMaterialFilter));
    const paths = new Set(files.map((f) => f.relPath));
    const deliveries = records?.filter((d) => d.files.some((f) => paths.has(f.relPath))) ?? [];
    const reasons = new Map<string, string[]>();
    for (const alert of snapshot.staleAlerts ?? [])
      reasons.set(alert.fileRelPath, [...(reasons.get(alert.fileRelPath) ?? []), alert.reason]);
    return { files, paths, deliveries, reasons };
  }, [activeMaterialFilter, snapshot, records]);
  if (!activeMaterialFilter || !details)
    return bottom ? <div>请在侧栏选择物料</div> : null;
  const visible = details.files.filter(
    (f) => !review || f.needsReview || details.reasons.has(f.relPath),
  );
  if (sorted) visible.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return (
    <details
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
      style={{ position: 'relative' }}
    >
      <summary style={{ cursor: 'pointer' }}><FileTextIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
        {fixed ? '已固定' : '物料详情'} · {activeMaterialFilter} · {details.files.length} 个文件
      </summary>
      {open && (
        <section
          className="bg-popover text-popover-foreground"
          style={{
            padding: 12,
            maxHeight: 320,
            overflow: 'auto',
            borderRadius: 10,
          }}
        >
          <button
            className="fl-toolbar-btn"
            onClick={() => {
              const next = fixed ? null : activeMaterialFilter;
              setFixed(next);
              saveView({ fixed: next });
            }}
          >{fixed ? <PinOffIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" /> : <PinIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />}
            {fixed ? '跟随选择' : '固定此物料'}
          </button>
          <button
            className="fl-toolbar-btn"
            aria-pressed={sorted}
            onClick={() => {
              setSorted(!sorted);
              saveView({ sorted: !sorted });
            }}
          >{sorted ? <UndoIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" /> : <ArrowDownIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />}
            {sorted ? '恢复顺序' : '按路径排序'}
          </button>
          <label>
            <input
              type="checkbox"
              checked={review}
              onChange={(e) => {
                setReview(e.target.checked);
                saveView({ review: e.target.checked });
              }}
            />
            只看需复核
          </label>
          <div>
            需复核{' '}
            {details.files.filter((f) => f.needsReview || details.reasons.has(f.relPath)).length} ·
            按当前归属查找 · 相关交付 {details.deliveries.length}
          </div>
          {details.deliveries.map((d) => (
            <div key={d.id}>
              {d.sentAt} · {d.recipient}
            </div>
          ))}
          <span className="inline-flex min-w-0 items-center"><FileIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" /><select
            aria-label="追加物料文件"
            style={{ maxWidth: 210 }}
            value={appendPath}
            onChange={(e) => setAppendPath(e.target.value)}
          >
            <option value="">选择要加入的文件</option>
            {snapshot.files
              .filter((f) => !details.paths.has(f.relPath) && !f.isBackup && !f.isNoise)
              .map((f) => (
                <option key={f.relPath} value={f.relPath}>
                  {f.relPath}
                </option>
              ))}
          </select></span>
          <button
            className="fl-toolbar-btn"
            disabled={!appendPath || analyzing || details.paths.has(appendPath)}
            onClick={() => {
              void api.appendMaterial(appendPath, activeMaterialFilter);
              setAppendPath('');
            }}
          ><PlusIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
            追加归属
          </button>

          {visible.map((f) => (
            <div key={f.relPath}>
              <button
                style={{ overflowWrap: 'anywhere', textAlign: 'left' }}
                onClick={() => api.inspectFile(f.relPath)}
              ><FileIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
                {f.needsReview ? '需复核 · ' : ''}
                {f.relPath}
              </button>
              {api
                .getConfig()
                .overrides?.fileMaterials[f.relPath]?.includes(activeMaterialFilter) && (
                <button
                  className="fl-toolbar-btn"
                  disabled={analyzing}
                  onClick={() => void api.removeMaterialMembership(f.relPath, activeMaterialFilter)}
                ><XIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
                  移除此归属
                </button>
              )}
              {details.reasons.get(f.relPath)?.join(' / ')}
            </div>
          ))}
        </section>
      )}
    </details>
  );
}
