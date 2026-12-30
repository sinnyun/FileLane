import { useState } from 'react';
import type { Context } from 'cordis';
import { CheckIcon, FolderOpenIcon, SearchIcon } from '@shared/icons';
import { IPC_COMMANDS } from '@shared/protocol';

type Choice = 'local' | 'remote';
type FileStatus = 'unchanged' | 'remote' | 'both' | 'missing';
interface ReviewFile {
  rel: string;
  status: FileStatus;
  localPath?: string;
  remotePath?: string;
  localSha?: string | null;
  remoteSha?: string | null;
  localExists: boolean;
  remoteExists: boolean;
}
interface Review {
  base: string;
  revision: string;
  files: ReviewFile[];
}
const labels: Record<FileStatus, string> = {
  unchanged: '归档中的此文件未改变',
  remote: '仅归档版本改变',
  both: '两边都有修改',
  missing: '一侧文件缺失',
};
function needsChoice(f: ReviewFile) {
  return f.status === 'both' || f.status === 'missing';
}
const glyph = { size: 14, 'aria-hidden': true, className: 'lib-action-glyph' } as const;

export function ArchiveReview({
  ctx,
  path,
  busy,
  run,
  recheck,
  notify,
}: {
  ctx: Context;
  path: string;
  busy: boolean;
  run: (message: string, work: () => Promise<void>) => Promise<void>;
  recheck: () => Promise<void>;
  notify: (message: string) => void;
}) {
  const [review, setReview] = useState<Review>();
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const project = path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
  async function inspect() {
    setReview(undefined);
    setChoices({});
    const data = (await ctx.bridge.invoke(IPC_COMMANDS.LIBRARY_ARCHIVE, {
      action: 'autoReview',
      path,
    })) as Review;
    if (
      !data?.revision ||
      !Array.isArray(data.files) ||
      data.files.some((f) => !Object.hasOwn(labels, f.status))
    )
      throw Error('未能核对完整的归档状态，本地工作文件不变。');
    setReview(data);
  }
  async function adopt() {
    if (!review || !complete) return;
    const annotations = Object.fromEntries(
      review.files
        .filter((f) => f.status !== 'unchanged')
        .map((f) => [
          f.rel,
          {
            choice: f.status === 'remote' ? 'remote' : choices[f.rel],
            localSha: f.localSha ?? null,
            remoteSha: f.remoteSha ?? null,
          },
        ]),
    );
    // Never retry or reuse user choices against a changed revision / file digest.
    setReview(undefined);
    setChoices({});
    const done = (await ctx.bridge.invoke(IPC_COMMANDS.LIBRARY_ARCHIVE, {
      action: 'autoAdopt',
      path,
      rel: review.revision,
      annotations,
    })) as { preserved?: string[] };
    notify(
      '已确认归档版本。请通过「本地编辑」重新打开。' +
        (done?.preserved?.length ? ' 保留的原工作文件：' + done.preserved.join('；') : ''),
    );
    await recheck();
  }
  const complete = !!review && review.files.every((f) => !needsChoice(f) || !!choices[f.rel]);
  function reveal(filePath: string) {
    void run('', async () => {
      await ctx.bridge.invoke(IPC_COMMANDS.FS_REVEAL_ENTRY, { path: filePath });
    });
  }
  return (
    <section className="lib-tool-card" aria-label={'核对外部更新：' + project}>
      <strong>{project} · 原归档已被外部更新</strong>
      <small>
        本项目已暂停自动写入。先保存并关闭正在编辑的文件；核对前不会用任一侧覆盖另一侧。
      </small>
      <button disabled={busy} onClick={() => void run('正在读取归档版本并核对工作文件…', inspect)}>
        <SearchIcon {...glyph} /> {review ? '重新核对' : '核对外部更新'}
      </button>
      {review && (
        <>
          <div className="lib-sync-list">
            {review.files.map((f) => (
              <div key={f.rel} className="lib-sync-item">
                <strong className="lib-tool-path">{f.rel}</strong>
                <small>
                  {labels[f.status]}
                  {f.status === 'remote' && ' · 确认后采用归档内容，旧工作文件保留。'}
                </small>
                <div className="lib-row">
                  {f.localExists && f.localPath && (
                    <button disabled={busy} onClick={() => reveal(f.localPath!)}>
                      <FolderOpenIcon {...glyph} /> 定位本机文件
                    </button>
                  )}
                  {f.remoteExists && f.remotePath && (
                    <button disabled={busy} onClick={() => reveal(f.remotePath!)}>
                      <FolderOpenIcon {...glyph} /> 定位归档核对副本
                    </button>
                  )}
                </div>
                {needsChoice(f) && (
                  <label>
                    处理方式
                    <select
                      aria-label={f.rel + ' 处理方式'}
                      value={choices[f.rel] ?? ''}
                      disabled={busy}
                      onChange={(e) => {
                        const choice = e.target.value as Choice;
                        setChoices((old) => ({ ...old, [f.rel]: choice }));
                      }}
                    >
                      <option value="" disabled>
                        请选择，不会自动覆盖
                      </option>
                      {f.localExists && (
                        <option value="local">保留本机修改，下次增量写入原归档</option>
                      )}
                      <option value="remote">
                        {f.remoteExists
                          ? '采用归档内容，保留旧工作文件'
                          : '按归档移除跟踪，不删除本机文件'}
                      </option>
                    </select>
                  </label>
                )}
              </div>
            ))}
          </div>
          <small>确认只处理上面核对的版本，不表示华为云端已完成同步。</small>
          <button
            disabled={busy || !complete}
            onClick={() => void run('正在按选择核对并保留工作文件…', adopt)}
          >
            <CheckIcon {...glyph} /> 确认处理并恢复自动更新
          </button>
        </>
      )}
    </section>
  );
}
