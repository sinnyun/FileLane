import {
  ArrowRightIcon,
  ImageIcon,
  ListChecksIcon,
  PauseIcon,
  PlayIcon,
  RotateCwIcon,
  ScanSearchIcon,
  SearchIcon,
  SettingsIcon,
  XIcon,
} from '@shared/icons';
import type { AssetAiConfig, AssetAiIndexMode } from '@shared/protocol';
import type { AssetAiController } from '../logic/aiClient';
import {
  canRunStage,
  coverage,
  displayStageEntry,
  enabledCapabilities,
  organizeModeChoices,
  organizeModeInfo,
  resourceChoices,
  stageNames,
} from '../logic/aiAssistant';
import { AssetAiAdvanced } from './AssetAiAdvanced';

type Props = {
  ai: AssetAiController;
  review: () => void;
  openConfig?: () => void;
  openFolderMaintenance?: () => void;
  handleStart: (mode: AssetAiIndexMode, force?: boolean) => Promise<void>;
  handleControl: (action: 'pause' | 'resume' | 'cancel') => Promise<void>;
  handleRollback: (r: Parameters<AssetAiController['rollback']>[0]) => Promise<void>;
  save: (c: AssetAiConfig) => Promise<boolean>;
};

function capabilityStatus(enabled: boolean, n: number | undefined, total: number) {
  if (!enabled) return { label: '未配置模型', tone: 'muted' as const, ratio: 0 };
  if (!total) return { label: '等待添加素材', tone: 'muted' as const, ratio: 0 };
  const ready = Math.min(total, Math.max(0, n ?? 0));
  if (ready >= total) return { label: '已就绪', tone: 'ready' as const, ratio: 100 };
  if (ready > 0)
    return {
      label: ready.toLocaleString() + ' 项可用',
      tone: 'partial' as const,
      ratio: Math.round((100 * ready) / total),
    };
  return { label: '待建立索引', tone: 'pending' as const, ratio: 0 };
}

export function AssetAiOverview({
  ai,
  review,
  openConfig,
  openFolderMaintenance,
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
  const count = (n: number | undefined) => (n ?? 0).toLocaleString();
  const activeCaps = enabledCapabilities(cfg);
  const [, modeTitle, modeDesc] = organizeModeInfo(cfg.organizeMode);
  const allReady =
    !!counts &&
    counts.totalEntries > 0 &&
    coverageData?.percent === 100 &&
    !counts.stale &&
    !counts.failed &&
    !st?.resumable;
  const pendingSuggestions = counts?.pendingSuggestions ?? 0;

  const title = st?.running
    ? st.paused
      ? '索引已暂停'
      : '正在处理素材'
    : !counts
      ? '读取索引状态…'
      : !counts.totalEntries
        ? '当前资产库还没有素材'
        : st?.resumable
          ? '上次索引尚未完成'
          : allReady && pendingSuggestions > 0
            ? '索引已就绪，有 ' + count(pendingSuggestions) + ' 条建议待确认'
            : allReady
              ? '资产库 AI 索引已就绪'
              : coverageData?.ready
                ? '资产库索引概览'
                : '准备为素材建立索引';

  const nextHint = st?.running
    ? '关闭此面板不会中断后台处理；搜索时会自动让出资源。'
    : !counts
      ? ''
      : !counts.totalEntries
        ? '先回到资产库添加索引目录或导入文件，再回来为素材建立 AI 索引。'
        : st?.resumable
          ? '已处理完的部分已保留，点击恢复即可继续补齐剩余素材。'
          : allReady
            ? '现在可以回到资产库：直接在顶部搜索框输入画面描述，或点击「以图搜索」查找相似素材。'
            : '点击「补齐未处理素材」，将自动为未索引素材建立' +
              (activeCaps.length ? '「' + activeCaps.join('、') + '」' : '所需 AI ') +
              '索引，原文件不会被修改。';

  const capabilities = counts
    ? ([
        {
          Icon: SearchIcon,
          label: '语义搜索',
          desc: '输入画面描述找素材，如「木质客厅海报」',
          enabled: !!cfg.embeddingModel,
          status: capabilityStatus(!!cfg.embeddingModel, counts.embeddingReady, counts.totalEntries),
        },
        {
          Icon: ImageIcon,
          label: '以图搜图',
          desc: '用参考图或选中素材找相似画面',
          enabled: !!cfg.imageModel,
          status: capabilityStatus(!!cfg.imageModel, counts.imageReady, counts.totalEntries),
        },
        {
          Icon: ScanSearchIcon,
          label: '内容识别',
          desc: '自动看图总结描述、属性与图中文字',
          enabled: !!(cfg.lightVisionModel || cfg.fullVisionModel),
          status: capabilityStatus(
            !!(cfg.lightVisionModel || cfg.fullVisionModel),
            coverageData?.visionCount,
            counts.totalEntries,
          ),
        },
      ] as const)
    : [];

  return (
    <section className="ai-assist-overview">
      <div className="ai-assist-hero">
        <div className="ai-assist-kicker">
          当前资产库 · {st?.running ? '后台处理中' : allReady ? '可直接搜索' : '下一步建议'}
        </div>
        <div className="ai-assist-title-row">
          <h2>{title}</h2>
          {st?.running && <strong>{pct}%</strong>}
        </div>
        {nextHint && <p className="ai-assist-hero-desc">{nextHint}</p>}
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
            <div className="ai-assist-action-row">
              {allReady && pendingSuggestions > 0 && (
                <button type="button" className="ai-assist-cta" onClick={review}>
                  <ListChecksIcon size={14} />
                  去审核建议（{count(pendingSuggestions)}）
                </button>
              )}
              <button
                type="button"
                className={allReady && pendingSuggestions > 0 ? 'archive-ai-mini-btn' : 'ai-assist-cta'}
                disabled={blocked || !counts?.totalEntries}
                onClick={() => void handleStart(st?.resumable ? 'resume' : 'incremental')}
              >
                <PlayIcon size={14} />
                {st?.resumable ? '恢复未完成任务' : '补齐未处理素材'}
              </button>
              {!!counts?.failed && canRunStage(cfg, 'retry') && (
                <button
                  type="button"
                  className="archive-ai-mini-btn"
                  disabled={blocked}
                  onClick={() => void handleStart('retry')}
                >
                  <RotateCwIcon size={13} />
                  重试失败项（{count(counts.failed)}）
                </button>
              )}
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
            {counts?.stale ? count(counts.stale) + ' 项素材已变更需要更新。' : ''}
            {counts?.failed ? count(counts.failed) + ' 项含失败阶段，可点击上方重试。' : ''}
          </p>
        )}
      </div>

      {counts && (
        <div className="ai-assist-section-block">
          <div className="ai-assist-section-head">
            <h3>当前库 AI 能力状态</h3>
            <span>各项能力独立统计，不会重复相加</span>
          </div>
          <div className="ai-assist-capability-grid">
            {capabilities.map(({ Icon, label, desc, enabled, status }) => (
              <div key={label} className="ai-assist-cap-card" data-tone={status.tone}>
                <div className="ai-assist-cap-top">
                  <span className="ai-assist-cap-title">
                    <Icon size={15} />
                    <span>{label}</span>
                  </span>
                  <strong>{status.label}</strong>
                </div>
                <p>{desc}</p>
                {enabled && counts.totalEntries > 0 ? (
                  <div className="ai-assist-cap-bar" aria-hidden="true">
                    <span style={{ width: status.ratio + '%' }} />
                  </div>
                ) : !enabled && openConfig ? (
                  <button
                    type="button"
                    className="ai-assist-inline-action"
                    onClick={openConfig}
                  >
                    <SettingsIcon size={12} />
                    去配置此模型
                  </button>
                ) : null}
              </div>
            ))}
            <div
              className="ai-assist-cap-card"
              data-tone={pendingSuggestions > 0 ? 'partial' : 'ready'}
            >
              <div className="ai-assist-cap-top">
                <span className="ai-assist-cap-title">
                  <ListChecksIcon size={15} />
                  <span>整理建议</span>
                </span>
                <button className="ai-assist-link" type="button" onClick={review}>
                  {pendingSuggestions ? count(pendingSuggestions) + ' 条待审核' : '查看建议'}
                </button>
              </div>
              <p>当前模式：{modeTitle}</p>
            </div>
          </div>
        </div>
      )}

      <div className="ai-assist-quick-settings">
        <div className="ai-assist-quick-row">
          <label>
            <span>整理方式</span>
            <select
              aria-label="整理方式"
              value={cfg.organizeMode}
              disabled={busy}
              onChange={(e) =>
                void save({
                  ...cfg,
                  organizeMode: e.target.value as AssetAiConfig['organizeMode'],
                })
              }
            >
              {organizeModeChoices.map(([id, label]) => (
                <option value={id} key={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>运行模式</span>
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
        <p className="ai-assist-footnote">{modeDesc}</p>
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
          {openConfig && (
            <button type="button" className="ai-assist-inline-action" onClick={openConfig}>
              修改模型与详细设置
              <ArrowRightIcon size={12} />
            </button>
          )}
        </div>
      </div>

      <AssetAiAdvanced
        ai={ai}
        blocked={blocked}
        handleStart={handleStart}
        handleRollback={handleRollback}
        openFolderMaintenance={openFolderMaintenance}
      />
    </section>
  );
}
