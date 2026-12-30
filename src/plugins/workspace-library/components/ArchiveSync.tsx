import { useEffect, useState } from 'react';
import type { Context } from 'cordis';
import { SearchIcon, ShieldIcon, FolderInputIcon, FolderOpenIcon } from '@shared/icons';
import { IPC_COMMANDS } from '@shared/protocol';
import { size, type Library, type Project } from '../logic/model';
import type { useLibrary } from '../logic/store';
import { lockKey } from '../logic/lockEvidence';

import { backups, type Backup } from '../logic/automatic';
import { ArchiveReview } from './ArchiveReview';

const roles = {
  local: '本地项目库',
  primary: '同步主机',
  replica: '同步只读副本',
  auto: '同步主机 · 自动增量更新原归档',
};
type Mode = keyof typeof roles;
const labels = {
  identical: '内容相同',
  different: '内容不同，保留核对',
  missing: '缺少原件，保留副本',
  pending: '大小相同，待比对',
  unknown: '无法核验，保留副本',
};
interface Row {
  project: string;
  rel: string;
  original: string;
  bytes?: number;
  originalBytes?: number;
  status: keyof typeof labels;
  reason?: string;
  digest?: string;
}
type Report = { rows: Row[]; errors: string[]; projects: number };
const keyOf = (r: Row) => JSON.stringify([r.project, r.rel]);
function request<T>(ctx: Context, path: string, action: string, args?: Record<string, unknown>) {
  return ctx.bridge.invoke(IPC_COMMANDS.LIBRARY_ARCHIVE, { action, path, ...args }) as Promise<T>;
}

export function useArchiveModes(ctx: Context, libs: Library[]) {
  const [modes, setModes] = useState<Record<string, Mode>>({});
  const [automatic, setAutomatic] = useState<Record<string, Backup | undefined>>({});
  useEffect(
    () =>
      backups(ctx).subscribe((path, data) => setAutomatic((prev) => ({ ...prev, [path]: data }))),
    [ctx],
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const paths = JSON.stringify(libs.filter((l) => !l.web).map((l) => l.path));
  useEffect(() => {
    if (!ctx.bridge.isTauri()) return;
    let active = true;
    for (const path of JSON.parse(paths) as string[]) {
      void request<{ mode: Mode; automatic?: Backup }>(ctx, path, 'status')
        .then((result) => {
          if (!active || !result?.mode) return;
          backups(ctx).configure(path, result.automatic);
          setModes((prev) => ({ ...prev, [path]: result.mode }));
          setErrors((prev) => ({ ...prev, [path]: '' }));
        })
        .catch((e) => {
          if (active) setErrors((prev) => ({ ...prev, [path]: String(e) }));
        });
    }
    return () => {
      active = false;
    };
  }, [ctx, paths]);
  function forProject(p: Project): Mode {
    const path = libs.find(
      (l) => lockKey(l.path) === lockKey(p.path).replace(/\/[^/]+$/, ''),
    )?.path;
    return (path && modes[path]) || 'local';
  }
  async function change(path: string, syncMode: Mode) {
    const result = await request<{ mode: Mode; automatic?: Backup }>(ctx, path, 'setSyncMode', {
      syncMode,
    });
    backups(ctx).configure(path, result.automatic);
    setModes((prev) => ({ ...prev, [path]: result.mode }));
    setErrors((prev) => ({ ...prev, [path]: '' }));
  }
  return { modes, errors, forProject, change, automatic };
}

export function ArchiveSync({
  ctx,
  store,
  initial,
  modes,
  busy,
  setBusy,
}: {
  ctx: Context;
  store: ReturnType<typeof useLibrary>;
  initial?: string;
  modes: ReturnType<typeof useArchiveModes>;
  busy: boolean;
  setBusy: (busy: boolean) => void;
}) {
  const libraries = store.libs.filter((l) => !l.web);
  const [path, choose] = useState(initial || libraries[0]?.path);
  const lib = libraries.find((l) => l.path === path);
  const [report, setReport] = useState<Report>();
  const [selected, select] = useState<string[]>([]);
  const [notice, say] = useState('');
  const [failures, setFailures] = useState<string[]>([]);
  const [destination, setDestination] = useState('');
  if (!lib) return <p>请先添加桌面项目库。</p>;
  const mode = modes.modes[path];
  const auto = modes.automatic[path];
  function openFolder(folder: string) {
    void ctx.bridge
      .invoke(IPC_COMMANDS.FS_OPEN_ENTRY, { path: folder })
      .catch((e) => setFailures([String(e)]));
  }
  const canIsolate = mode === 'local' || mode === 'primary';
  const identical = report?.rows.filter((r) => r.status === 'identical' && r.digest) ?? [];
  const chosen = identical.filter((r) => selected.includes(keyOf(r)));
  const bytes = chosen.reduce((sum, r) => sum + (r.bytes ?? 0), 0);
  const locked = lib.projects.filter(
    (p) =>
      p.archiveInfo?.lockStatus?.locked ||
      p.archiveInfo?.lockStatus?.partial ||
      p.archiveInfo?.protectedLock,
  ).length;
  function clearSelection() {
    select([]);
    setDestination('');
  }
  async function run(message: string, work: () => Promise<void>) {
    setBusy(true);
    say(message);
    setFailures([]);
    try {
      await work();
    } catch (e) {
      say('操作未完成');
      setFailures([String(e)]);
    } finally {
      setBusy(false);
    }
  }
  function scan(compare: boolean) {
    clearSelection();
    setReport(undefined);
    void run(compare ? '正在逐项读取本地分卷并比对 SHA-256…' : '正在扫描项目目录…', async () => {
      const result = await request<Report>(
        ctx,
        path,
        compare ? 'compareConflicts' : 'scanConflicts',
      );
      setReport(result);
      say('');
    });
  }
  function isolate() {
    void run('正在重新核验并隔离所选副本…', async () => {
      const result = await request<{ moved: Row[]; errors: string[]; path: string }>(
        ctx,
        path,
        'isolateConflicts',
        {
          selection: chosen.map(({ project, rel, original, digest }) => ({
            project,
            rel,
            original,
            digest,
          })),
          destination,
        },
      );
      const done = new Set(result.moved.map(keyOf));
      clearSelection();
      setReport((prev) => prev && { ...prev, rows: prev.rows.filter((r) => !done.has(keyOf(r))) });
      setFailures(result.errors);
      const message = '已隔离 ' + done.size + ' 项 · ' + result.path;
      say(message);
      store.setStatus(message);
      const affected = lib?.projects.filter((p) =>
        result.moved.some((row) => row.project === p.name),
      );
      if (affected?.length) await store.update(affected, false);
    });
  }
  return (
    <>
      <label>
        项目库
        <select
          value={path}
          disabled={busy}
          onChange={(e) => {
            choose(e.target.value);
            clearSelection();
            setReport(undefined);
            say('');
            setFailures([]);
          }}
        >
          {libraries.map((l) => (
            <option key={l.path} value={l.path}>
              {l.name} · {l.path}
            </option>
          ))}
        </select>
      </label>
      <section className="lib-tool-card">
        <strong>华为家庭存储 · 更新原归档</strong>
        <small>
          只在主工作电脑开启，其他电脑请选择「同步只读副本」。原项目库不用搬，也不用整库复制。
          在项目中选择「本地编辑」后，保存到工作文件，FileLane 运行时会把修改增量写回原分卷归档。
        </small>
        {mode !== 'auto' ? (
          <button
            className="primary"
            disabled={busy || !mode || mode === 'replica'}
            title={mode === 'replica' ? '只读副本不能自动写入，请在主工作电脑开启。' : undefined}
            onClick={() =>
              void run('正在识别同步盘并配置本机工作区…', async () => {
                await modes.change(path, 'auto');
                say('已开启自动更新，不迁移现有项目库。');
              })
            }
          >
            <ShieldIcon size={14} aria-hidden="true" className="lib-action-glyph" />{' '}
            一键开启原归档自动更新
          </button>
        ) : auto ? (
          <>
            <strong>已开启 · {auto.tracked} 个本地编辑文件</strong>
            <small role="status">
              {auto.checking
                ? '正在检查工作文件；如有稳定变更，将准备增量并回读校验。'
                : auto.pending
                  ? auto.pending + ' 个工作文件等待保存稳定。'
                  : !auto.last && !auto.issues?.length && !auto.review?.length
                    ? '等待本地编辑。'
                    : ''}
            </small>
            {!!auto.last && (
              <small>上次原归档更新 · {new Date(auto.last).toLocaleString()}（已在本机写入）</small>
            )}
            <small>
              云端传输由华为客户端负责；FileLane 不能确认上传完成，也不能阻止同步盘删除文件。
            </small>
            <div className="lib-row">
              <button disabled={busy} onClick={() => openFolder(auto.work)}>
                <FolderOpenIcon size={14} aria-hidden="true" className="lib-action-glyph" />{' '}
                打开本地工作区
              </button>
              <button
                disabled={busy || auto.checking}
                onClick={() => void backups(ctx).check(path)}
              >
                <SearchIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 立即检查
              </button>
            </div>
            {auto.issues?.map((issue) => (
              <small role="alert" key={issue}>
                {issue}
              </small>
            ))}
            {auto.review?.map((root) => (
              <ArchiveReview
                key={root}
                ctx={ctx}
                path={root}
                busy={busy}
                run={(msg, action) =>
                  run(msg, async () => {
                    await action();
                    say((old) => (old === msg ? '' : old));
                  })
                }
                notify={say}
                recheck={() => backups(ctx).check(path)}
              />
            ))}
          </>
        ) : (
          <small role="status">正在读取本机工作区状态…</small>
        )}
        {notice && (
          <div role="status" className="lib-tool-path">
            {notice}
          </div>
        )}
        {failures.map((msg, i) => (
          <small key={i} role="alert" className="lib-tool-path">
            {msg}
          </small>
        ))}
        <label>
          本机归档模式
          <select
            value={mode ?? ''}
            disabled={busy}
            onChange={(e) => {
              const next = e.target.value as Mode;
              void run('正在保存本机设置…', async () => {
                await modes.change(path, next);
                say('已保存本机设置 · ' + roles[next]);
              });
            }}
          >
            {!mode && (
              <option disabled value="">
                正在读取本机设置
              </option>
            )}
            {Object.entries(roles).map(([id, name]) => (
              <option key={id} value={id} disabled={id === 'auto' && mode === 'replica'}>
                {name}
              </option>
            ))}
          </select>
        </label>
        {modes.errors[path] && <small role="alert">{modes.errors[path]}</small>}
        <small>
          {mode === 'auto'
            ? '切换模式将停止自动更新，保留同步盘外的工作文件和原归档。'
            : mode === 'local'
              ? '多台电脑同步时，只指定一台同步主机，其余选择同步只读副本。'
              : mode === 'primary'
                ? '仅主机提交归档。提交前等同步完成并暂停同步，校验通过后恢复。保留工作文件，不自动上锁。'
                : mode === 'replica'
                  ? '只读副本可预览、挂载、校验和另存到库外。请在主机处理冲突；确需更换主机时先停止旧主机写入。'
                  : '模式尚未确认，请检查库路径。'}
        </small>
        <small>
          切换模式不会解除已有防删锁，也不会更改同步软件设置。
          {locked > 0 && '索引显示 ' + locked + ' 个项目可能仍被锁定。'}
          {'如仍有锁，请在「防删锁与迁移」核验；不会自动解锁。'}
        </small>
      </section>
      <section className="lib-tool-card">
        <div className="lib-row">
          <button disabled={busy} onClick={() => scan(false)}>
            <SearchIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 扫描整库冲突
          </button>
          <button
            disabled={busy || !report?.rows.some((r) => r.status === 'pending')}
            onClick={() => scan(true)}
          >
            <ShieldIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 比对 SHA-256
          </button>
        </div>
        <small>
          先暂停各端同步。比对会读取大小相同的本地文件，可能耗时较长。内容不同或缺少原件时，保留整套分卷和清单，单独校验版本。
        </small>
        {report?.errors.map((msg, i) => (
          <small key={i} role="alert" className="lib-tool-path">
            {msg}
          </small>
        ))}
        {report && (
          <>
            <strong>
              扫描 {report.projects} 个项目 · 疑似冲突 {report.rows.length} 项 · 相同{' '}
              {identical.length} 项{report.errors.length > 0 && ' · 部分项目未能检查'}
            </strong>
            <div className="lib-sync-list">
              {report.rows.map((row) => (
                <div className="lib-sync-item" key={keyOf(row)}>
                  <label className="lib-check-row">
                    <input
                      type="checkbox"
                      disabled={busy || !row.digest || row.status !== 'identical' || !canIsolate}
                      checked={selected.includes(keyOf(row))}
                      onChange={(e) => {
                        setDestination('');
                        select(
                          e.target.checked
                            ? [...selected, keyOf(row)]
                            : selected.filter((k) => k !== keyOf(row)),
                        );
                      }}
                    />
                    <span className="lib-tool-path">
                      {row.project} / {row.rel}
                    </span>
                  </label>
                  <small>
                    {labels[row.status]}
                    {row.bytes != null && ' · ' + size(row.bytes)} · 原件 {row.original}
                    {row.originalBytes != null && ' · ' + size(row.originalBytes)}
                  </small>
                  {row.reason && <small>{row.reason}</small>}
                </div>
              ))}
            </div>
            {identical.length > 0 && canIsolate && (
              <>
                <div className="lib-row">
                  <button
                    disabled={busy}
                    onClick={() => {
                      setDestination('');
                      select(chosen.length === identical.length ? [] : identical.map(keyOf));
                    }}
                  >
                    {chosen.length === identical.length ? '取消全选' : '选择全部相同副本'}
                  </button>
                  <button
                    disabled={busy || !chosen.length}
                    onClick={() =>
                      void run('请选择同盘、同步范围外的目录', async () => {
                        const picked = await ctx.bridge.invoke(IPC_COMMANDS.HOST_PICK_DIRECTORY, {
                          title: '选择同盘且不参与同步的隔离目录',
                        });
                        setDestination(picked?.path ?? '');
                        say('');
                      })
                    }
                  >
                    <FolderInputIcon size={14} aria-hidden="true" className="lib-action-glyph" />{' '}
                    选择隔离目录
                  </button>
                </div>
                {destination && (
                  <>
                    <span className="lib-tool-path">{destination}</span>
                    <small>
                      确认已暂停同步并备份。隔离会移走项目内的重复副本，恢复同步后可能向其他设备传播移除操作。原件保留。
                    </small>
                    <button className="primary" disabled={busy} onClick={isolate}>
                      确认隔离 {chosen.length} 项 · {size(bytes)}
                    </button>
                  </>
                )}
              </>
            )}
          </>
        )}
      </section>
    </>
  );
}
