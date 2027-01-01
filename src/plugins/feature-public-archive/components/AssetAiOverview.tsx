import {
  ImageIcon,
  ListChecksIcon,
  PauseIcon,
  PlayIcon,
  ScanSearchIcon,
  SearchIcon,
  XIcon,
} from '@shared/icons';
import type { AssetAiConfig, AssetAiIndexMode } from '@shared/protocol';
import type { AssetAiController } from '../logic/aiClient';
import { coverage, resourceChoices, stageNames, displayStageEntry } from '../logic/aiAssistant';
import { AssetAiAdvanced } from './AssetAiAdvanced';

type Props = {
  ai: AssetAiController;
  review: () => void;
  handleStart: (mode: AssetAiIndexMode, force?: boolean) => Promise<void>;
  handleControl: (action: 'pause' | 'resume' | 'cancel') => Promise<void>;
  handleRollback: (r: Parameters<AssetAiController['rollback']>[0]) => Promise<void>;
  save: (c: AssetAiConfig) => Promise<boolean>;
};
function state(enabled: boolean, n: number | undefined, total: number) {
  return !enabled
    ? '未配置模型'
    : !total
      ? '等待添加素材'
      : n
        ? n >= total
          ? '已就绪'
          : n.toLocaleString() + ' 项可用'
        : '待建立索引';
}
export function AssetAiOverview({
  ai,
  review,
  handleControl,
  handleStart,
  handleRollback,
  save,
}: Props) {
  const st = ai.status,
    counts = st?.counts,
    cfg = ai.config;
  const coverageData = counts && coverage(cfg, counts);
  const busy = ai.busy || !ai.isDesktop || !ai.vaultId || !counts;
  const blocked = busy || !!st?.running;
  const pct = st?.total
    ? Math.max(0, Math.min(100, Math.round((100 * st.processed) / st.total)))
    : 0;
  const title = st?.running
    ? st.paused
      ? '索引已暂停'
      : '正在处理素材'
    : !counts
      ? '读取索引状态…'
      : !counts.totalEntries
        ? '当前资产库还没有素材'
        : coverageData?.ready
          ? '资产库索引概览'
          : '准备为素材建立索引';
  const count = (n: number | undefined) => (n ?? 0).toLocaleString();
  return (
    <section className="ai-assist-overview">
      <div className="ai-assist-hero">
        <div className="ai-assist-kicker">当前资产库</div>
        <div className="ai-assist-title-row">
          <h2>{title}</h2>
          {st?.running && <strong>{pct}%</strong>}
        </div>
        {st?.running ? (
          <>
            <progress aria-label="当前任务进度" value={st.processed} max={Math.max(1, st.total)} />
            <p>
              {stageNames[st.mode as AssetAiIndexMode] || '索引任务'} · 已处理 {count(st.processed)}{' '}
              / {count(st.total)} 个阶段
            </p>
            <p className="ai-assist-footnote">
              成功 {count(st.succeeded)} · 跳过 {count(st.skipped)} · 失败 {count(st.failed)}
              {st.currentEntryTitle ? ' · ' + displayStageEntry(st.currentEntryTitle) : ''}
            </p>
            <div className="ai-assist-action-row">
              <button
                type="button"
                className="ai-assist-cta"
                disabled={busy}
                onClick={() => void handleControl(st.paused ? 'resume' : 'pause')}
              >
                {st.paused ? <PlayIcon size={14} /> : <PauseIcon size={14} />}{' '}
                {st.paused ? '继续处理' : '暂停任务'}
              </button>
              <button
                type="button"
                className="archive-ai-mini-btn"
                disabled={busy}
                onClick={() => void handleControl('cancel')}
              >
                <XIcon size={14} />
                取消任务
              </button>
            </div>
          </>
        ) : (
          <>
            {coverageData && coverageData.total > 0 && (
              <>
                <progress
                  aria-label={coverageData.label + '覆盖率'}
                  max={100}
                  value={coverageData.percent}
                />
                <p>
                  {coverageData.label}覆盖 {count(coverageData.ready)} / {count(coverageData.total)}{' '}
                  项（{coverageData.percent}%）
                </p>
              </>
            )}
            {counts && !counts.totalEntries && <p>先往资产库添加素材，再回来建立索引。</p>}
            <div className="ai-assist-action-row">
              <button
                type="button"
                className="ai-assist-cta"
                disabled={blocked || !counts?.totalEntries}
                onClick={() => void handleStart(st?.resumable ? 'resume' : 'incremental')}
              >
                <PlayIcon size={14} />
                {st?.resumable ? '恢复未完成任务' : '补齐未处理素材'}
              </button>
            </div>
          </>
        )}
        {st?.message && (
          <p className="ai-assist-footnote" role="status">
            {st.message}
          </p>
        )}
        {!!(counts?.stale || counts?.failed) && (
          <p className="ai-assist-footnote">
            {counts?.stale ? count(counts.stale) + ' 项需要更新。' : ''}
            {counts?.failed ? count(counts.failed) + ' 项含失败阶段，可在高级任务重试。' : ''}
          </p>
        )}
      </div>
      {counts && (
        <div className="ai-assist-coverage">
          {(
            [
              [
                SearchIcon,
                '语义搜索',
                state(!!cfg.embeddingModel, counts.embeddingReady, counts.totalEntries),
              ],
              [
                ImageIcon,
                '以图搜图',
                state(!!cfg.imageModel, counts.imageReady, counts.totalEntries),
              ],
              [
                ScanSearchIcon,
                '内容识别',
                state(
                  !!(cfg.lightVisionModel || cfg.fullVisionModel),
                  coverageData?.visionCount,
                  counts.totalEntries,
                ),
              ],
            ] as const
          ).map(([Icon, label, value]) => (
            <div key={label}>
              <Icon size={16} />
              <span>{label}</span>
              <strong>{value}</strong>
            </div>
          ))}
          <div>
            <ListChecksIcon size={16} />
            <span>整理建议</span>
            <button className="ai-assist-link" type="button" onClick={review}>
              {counts.pendingSuggestions
                ? count(counts.pendingSuggestions) + ' 条待审核'
                : '查看建议'}
            </button>
          </div>
        </div>
      )}
      <div className="ai-assist-controls">
        <label>
          <input
            type="checkbox"
            checked={cfg.autoIndex}
            disabled={busy}
            onChange={(e) => void save({ ...cfg, autoIndex: e.target.checked })}
          />
          自动索引新增素材
        </label>
        <label>
          运行模式
          <select
            aria-label="运行模式"
            value={cfg.resourceMode}
            disabled={busy}
            onChange={(e) =>
              void save({ ...cfg, resourceMode: e.target.value as AssetAiConfig['resourceMode'] })
            }
          >
            {resourceChoices.map(([id, label]) => (
              <option value={id} key={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <AssetAiAdvanced
        ai={ai}
        blocked={blocked}
        handleStart={handleStart}
        handleRollback={handleRollback}
      />
    </section>
  );
}
