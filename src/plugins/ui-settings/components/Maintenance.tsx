import {
  CheckIcon,
  DownloadIcon,
  FolderInputIcon,
  HardDriveIcon,
  SearchIcon,
  TrashIcon,
  XIcon,
} from '@shared/icons';
import { useRef, useState, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import type { IpcCommandMap } from '@shared/protocol';
import { forgetFolderThumbUrls } from '@core/file-browser/logic/folderThumbPreview';
import { forgetRecentThumbs } from '@core/file-browser/components/FileBrowserThumb';
import { downloadJson, exportSettings, prepareImport } from '../logic/backup';

type Props = { ctx: Context };
export function BackupPanel({ ctx }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [message, status] = useState('');
  const [pending, preview] = useState<string>();
  const sections = () => ctx.ui.getSnapshot().settings;
  async function load(file: File) {
    preview(undefined);
    try {
      if (file.size > 256 * 1024) throw new Error('设置文件超过 256 KB');
      const raw = await file.text();
      const { names, skipped } = prepareImport(raw, sections());
      status(
        '将覆盖以下分类中的同名选项：' +
          names.join('、') +
          (skipped ? '。跳过 ' + skipped + ' 个未启用的分类' : ''),
      );
      preview(raw);
    } catch (error) {
      status(error instanceof SyntaxError ? 'JSON 文件格式错误' : String(error));
    }
  }
  function apply() {
    if (!pending) return;
    try {
      prepareImport(pending, sections()).apply();
      status('设置已导入。启动和扫描选项将在下次运行时生效。');
    } catch (error) {
      status(String(error));
    }
    preview(undefined);
  }
  return (
    <div className="fl-settings-tools-panel">
      <p className="fl-settings-note">
        备份外观、文件浏览、项目布局、画布、项目库及性能偏好。不会导出文件路径、收藏、历史、插件启用状态或工具安装信息。
      </p>
      <div className="fl-settings-actions">
        <button
          className="fl-setting-action"
          onClick={() => downloadJson('FileLane-settings', exportSettings(sections()))}
        >
          <DownloadIcon size={14} aria-hidden="true" /> 导出设置
        </button>
        <button className="fl-setting-action" onClick={() => input.current?.click()}>
          <FolderInputIcon size={14} aria-hidden="true" /> 导入设置
        </button>
        <input
          hidden
          ref={input}
          aria-label="选择设置文件"
          type="file"
          accept=".json,application/json"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void load(file);
          }}
        />
      </div>
      <p role="status">{message}</p>
      {pending && (
        <div className="fl-settings-actions">
          <button
            className="fl-setting-action"
            onClick={() => {
              preview(undefined);
              status('已取消');
            }}
          >
            <XIcon size={14} aria-hidden="true" /> 取消
          </button>
          <button className="fl-setting-action" onClick={apply}>
            <CheckIcon size={14} aria-hidden="true" /> 确认导入
          </button>
        </div>
      )}
    </div>
  );
}

type Stats = IpcCommandMap['thumb:cache']['response'];
export function CachePanel({ ctx }: Props) {
  const [stats, update] = useState<Stats>();
  const [error, report] = useState('');
  const [busy, working] = useState(false);
  const [confirm, ask] = useState(false);
  async function run(action: 'stats' | 'clear') {
    ask(false);
    working(true);
    report('');
    try {
      const result = await ctx.bridge.invoke('thumb:cache', { action });
      if (action === 'clear') {
        forgetFolderThumbUrls();
        forgetRecentThumbs();
      }
      update(result);
    } catch (err) {
      report(String(err));
    } finally {
      working(false);
    }
  }
  return (
    <div className="fl-settings-tools-panel">
      <h3><HardDriveIcon size={14} aria-hidden="true" /> 全局缩略图缓存</h3>
      <p className="fl-settings-note">
        仅清理应用缓存目录内生成的缩略图。项目内缓存和原文件会保留。再次浏览时会按需生成。
      </p>
      {!ctx.bridge.isTauri() ? (
        <p>磁盘缓存管理仅在桌面端可用。</p>
      ) : (
        <>
          <p role="status">
            {busy
              ? '正在处理…'
              : error ||
                (stats
                  ? stats.files +
                    ' 张 · ' +
                    (stats.bytes / 1048576).toFixed(2) +
                    ' MB · 已清理 ' +
                    stats.removed +
                    ' 张' +
                    (stats.failed ? ' · 清理失败 ' + stats.failed + ' 张' : '')
                  : '点击统计查看磁盘占用')}
          </p>
          <div className="fl-settings-actions">
            {confirm ? (
              <>
                <button className="fl-setting-action" onClick={() => ask(false)}>
                  <XIcon size={14} aria-hidden="true" /> 取消
                </button>
                <button className="fl-setting-action" onClick={() => void run('clear')}>
                  <TrashIcon size={14} aria-hidden="true" /> 确认清理全局缓存
                </button>
              </>
            ) : (
              <>
                <button
                  className="fl-setting-action"
                  disabled={busy}
                  onClick={() => void run('stats')}
                >
                  <HardDriveIcon size={14} aria-hidden="true" /> 统计缓存
                </button>
                <button className="fl-setting-action" disabled={busy} onClick={() => ask(true)}>
                  <TrashIcon size={14} aria-hidden="true" /> 清理缓存
                </button>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}

export function DiagnosticsPanel({ ctx }: Props) {
  const tasks = useSyncExternalStore(
    (cb) => ctx.tasks.subscribe(cb),
    () => ctx.tasks.getSnapshot(),
  );
  const [sample, setSample] = useState<{ totalIndexed: number; elapsedMs: number }>();
  const [error, report] = useState('');
  async function measure() {
    try {
      const { totalIndexed, elapsedMs } = await ctx.bridge.invoke('fs:query-index', {
        query: '',
        limit: 1,
      });
      setSample({ totalIndexed, elapsedMs });
      report('');
    } catch (err) {
      report(String(err));
    }
  }
  const info = {
    运行环境: ctx.bridge.isTauri() ? '桌面端' : '网页端',
    逻辑处理器: navigator.hardwareConcurrency || '未知',
    运行中任务: tasks.filter((t) => t.status === 'running').length,
    失败任务: tasks.filter((t) => t.status === 'failed').length,
    索引条目: sample?.totalIndexed ?? '未检测',
    索引查询耗时: sample ? sample.elapsedMs + ' ms' : '未检测',
  };
  return (
    <>
      <p className="fl-settings-note">
        任务数来自当前任务列表。报告仅包含下方数据，不含路径、搜索词或文件内容。
      </p>
      {Object.entries(info).map(([key, value]) => (
        <div className="fl-setting" key={key}>
          {key}
          <span>{value}</span>
        </div>
      ))}
      <div className="fl-settings-actions">
        <button className="fl-setting-action" onClick={() => void measure()}>
          <SearchIcon size={14} aria-hidden="true" /> 检测索引
        </button>
        <button
          className="fl-setting-action"
          onClick={() => downloadJson('FileLane-diagnostics', info)}
        >
          <DownloadIcon size={14} aria-hidden="true" /> 导出诊断报告
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
    </>
  );
}
