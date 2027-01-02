import { useEffect, useRef, useState } from 'react';
import type { Context } from 'cordis';
import type { AssetAiConfig, AssetAiIndexMode, AssetVaultFacets } from '@shared/protocol';
import {
  FolderIcon,
  ListChecksIcon,
  SettingsIcon,
  SlidersIcon,
  SparklesIcon,
  TagIcon,
} from '@shared/icons';
import { FloatingPanel } from '@core/floating-panel';
import { type AssetAiController } from '../logic/aiClient';
import {
  canRunStage,
  hasAiModel,
  isLoopbackService,
  modelRecommendation,
} from '../logic/aiAssistant';
import { AssetAiSetup } from './AssetAiSetup';
import { AssetAiOverview } from './AssetAiOverview';
import { AssetAiSettings } from './AssetAiSettings';
import { AssetAiReviewPanel } from './AssetAiReviewPanel';
import { AssetAiLab } from './AssetAiLab';
import { AssetAiFolderMaintenance } from './AssetAiFolderMaintenance';
import './AssetAiModal.css';

type Tab = 'index' | 'review' | 'config' | 'tools';
type ToolSection = 'rules' | 'folders' | 'eval';
type Props = {
  ctx: Context;
  ai: AssetAiController;
  open: boolean;
  onClose: () => void;
  selectedIds?: string[];
  facets?: AssetVaultFacets | null;
  reviewEntry?: { id: string; title: string } | null;
};
export function AssetAiModal({ open, ...props }: Props) {
  return open ? (
    <Assistant key={JSON.stringify([props.ai.vaultId, props.reviewEntry?.id])} {...props} />
  ) : null;
}
function Assistant({ ctx, ai, onClose, reviewEntry, selectedIds, facets }: Omit<Props, 'open'>) {
  const [tab, setTab] = useState<Tab>(reviewEntry ? 'review' : 'index');
  const [toolSection, setToolSection] = useState<ToolSection>('rules');
  const [draft, setDraft] = useState(ai.config);
  const [notice, setNotice] = useState('');
  const [working, setWorking] = useState(false);
  const [probedEndpoint, setProbedEndpoint] = useState<string | null>(null);
  const actionLock = useRef(false);
  const active = useRef(true);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const configured = hasAiModel(ai.config);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [tab, toolSection, configured]);
  useEffect(() => {
    setDraft(ai.config);
  }, [ai.config]);
  useEffect(() => {
    void ai.refresh();
  }, [ai.refresh]);
  const go = (v: Tab) => {
    setNotice('');
    setTab(v);
  };
  const openTools = (section: ToolSection) => {
    setNotice('');
    setToolSection(section);
    setTab('tools');
  };
  const run = async (fn: () => Promise<void>) => {
    if (actionLock.current) return false;
    actionLock.current = true;
    setWorking(true);
    setNotice('');
    try {
      await fn();
      return true;
    } catch (error) {
      if (active.current) setNotice(String(error));
      return false;
    } finally {
      actionLock.current = false;
      if (active.current) setWorking(false);
    }
  };
  const save = async (next: AssetAiConfig, customNotice?: string) => {
    if (!ai.isDesktop || !ai.vaultId) return false;
    const destinationChanged =
      ai.config.endpoint !== next.endpoint || ai.config.imageEndpoint !== next.imageEndpoint;
    const backgroundChange = next.autoIndex && !ai.config.autoIndex;
    if (
      backgroundChange &&
      !window.confirm(
        '仅在当前资产库打开时，自动处理新增和过期素材？图像和文字将发送至设置中的模型服务；若其他库已有授权，将改为当前库。',
      )
    )
      return false;
    return run(async () => {
      const saved = await ai.saveConfig(next);
      if (!active.current) return;
      setDraft(saved);
      setNotice(
        customNotice ??
          (destinationChanged && ai.config.autoIndex && !saved.autoIndex
            ? '配置已保存。服务地址已改变，请重新授权自动索引。'
            : '配置已保存'),
      );
      await ai.refresh();
    });
  };
  const handleStart = async (mode: AssetAiIndexMode, force = false) => {
    if (
      ai.busy ||
      !ai.vaultId ||
      !ai.isDesktop ||
      ai.status?.running ||
      !canRunStage(ai.config, mode)
    )
      return;
    if (mode === 'cleanup' && !window.confirm('删除未使用模型的向量索引？此操作无法撤销。')) return;
    if (force && !window.confirm('重新生成当前资产库的索引？现有结果将被替换。')) return;
    await run(async () => {
      const result = await ai.startIndex(mode, undefined, force);
      if (active.current)
        setNotice(
          result.running
            ? '任务已启动，关闭面板不会中断处理。'
            : result.message || '索引任务已完成',
        );
    });
  };
  const handleControl = async (action: 'pause' | 'resume' | 'cancel') => {
    await run(async () => {
      await ai.control(action);
    });
  };
  const handleRollback = async (args: Parameters<AssetAiController['rollback']>[0]) => {
    if (!window.confirm('撤销所选 AI 自动写入项？人工标签将保留。')) return;
    await run(async () => {
      const count = await ai.rollback(args);
      if (active.current) setNotice('已撤销 ' + count + ' 项');
    });
  };
  const handleProbe = async (launch: boolean) => {
    if (launch && !isLoopbackService(draft.endpoint)) return;
    await run(async () => {
      const reply = await ai.probeLmStudio(launch, {
        endpoint: draft.endpoint,
        apiKey: draft.apiKey,
      });
      if (!active.current) return;
      setProbedEndpoint(draft.endpoint);
      if (!reply.serverReachable) {
        setNotice(reply.error || '未连接，请检查服务地址并启动模型服务。');
        return;
      }
      const rec = modelRecommendation(reply);
      setDraft((prev) =>
        prev.endpoint !== draft.endpoint
          ? prev
          : {
              ...prev,
              lightVisionModel: prev.lightVisionModel || rec.vision,
              fullVisionModel: prev.fullVisionModel || rec.vision,
              embeddingModel: prev.embeddingModel || rec.text,
              imageModel:
                prev.imageModel ||
                (!prev.imageEndpoint || prev.imageEndpoint === prev.endpoint ? rec.image : ''),
            },
      );
      setNotice(
        '检测到 ' + reply.models.length + ' 个模型。已自动填入识别到的推荐项，请核对后点击「保存配置」。',
      );
    });
  };
  const tools = () => {
    const apps = (ctx as unknown as { apps?: { openPanel?: () => void } }).apps;
    if (apps?.openPanel) {
      apps.openPanel();
      onClose();
    } else ctx.ui.pushToast('请在「设置 → 应用与工具管理」中查看或关联 LM Studio', 'info');
  };
  const bound = { ...ai, busy: ai.busy || working };
  const statusPill = ai.status?.running
    ? ai.status.paused
      ? '已暂停'
      : '运行中'
    : !configured
      ? '未配置模型'
      : '已配置模型';
  const tabs = [
    ['index', '概览', SparklesIcon],
    ['review', '整理建议', ListChecksIcon],
    ['config', '模型设置', SettingsIcon],
    ['tools', '规则与维护', SlidersIcon],
  ] as const;
  const subTools = [
    ['rules', '整理词表', '设定 AI 可用的分组与标签规则', TagIcon],
    ['folders', '按目录维护', '按文件夹清除或重建 AI 数据', FolderIcon],
    ['eval', '测试与评测', '验证模型效果、对比搜索排序', ListChecksIcon],
  ] as const;

  return (
    <FloatingPanel
      ctx={ctx}
      panelId="asset-vault-ai-assistant"
      mode="native-modal"
      ariaLabel="AI 资产助手"
      closeAriaLabel="关闭 AI 资产助手"
      header={
        <div className="ai-assist-header-bar">
          <strong className="archive-ai-modal-title">
            <SparklesIcon size={18} /> AI 资产助手
          </strong>
          <span
            className="ai-assist-header-pill"
            data-tone={ai.status?.running ? 'running' : configured ? 'ready' : 'idle'}
          >
            {statusPill}
          </span>
        </div>
      }
      initialSize={{ width: 720, height: 660 }}
      minSize={{ width: 320, height: 300 }}
      onClose={onClose}
      className="ai-assist-panel"
    >
      <nav className="archive-ai-tabs" aria-label="助手页面" role="tablist">
        {tabs.map(([v, label, Icon]) => (
          <button
            key={v}
            type="button"
            role="tab"
            aria-selected={tab === v}
            tabIndex={tab === v ? 0 : -1}
            onKeyDown={(e) => {
              const idx = tabs.findIndex((t) => t[0] === v);
              const dest =
                e.key === 'ArrowLeft'
                  ? (idx + tabs.length - 1) % tabs.length
                  : e.key === 'ArrowRight'
                    ? (idx + 1) % tabs.length
                    : e.key === 'Home'
                      ? 0
                      : e.key === 'End'
                        ? tabs.length - 1
                        : -1;
              if (dest < 0) return;
              e.preventDefault();
              const target = tabs[dest][0];
              go(target);
              document.getElementById('ai-assist-tab-' + target)?.focus();
            }}
            aria-controls="ai-assist-content"
            id={'ai-assist-tab-' + v}
            className={tab === v ? 'active' : ''}
            onClick={() => go(v)}
          >
            <Icon size={14} />
            {label}
            {v === 'review' && !!ai.status?.counts?.pendingSuggestions && (
              <span className="ai-assist-count">{ai.status.counts.pendingSuggestions}</span>
            )}
          </button>
        ))}
      </nav>
      <div
        ref={bodyRef}
        id="ai-assist-content"
        className="archive-ai-modal-body ai-assist-body"
        role="tabpanel"
        aria-labelledby={'ai-assist-tab-' + tab}
      >
        {(notice || ai.error) && (
          <p role="status" className="archive-ai-notice">
            {notice || ai.error}
          </p>
        )}
        {tab === 'tools' && (
          <div className="ai-assist-tools-shell">
            <div className="ai-assist-subnav" role="group" aria-label="规则与维护功能">
              {subTools.map(([id, label, desc, Icon]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={toolSection === id}
                  className={toolSection === id ? 'active' : ''}
                  title={desc}
                  onClick={() => setToolSection(id)}
                >
                  <Icon size={14} />
                  <span>{label}</span>
                </button>
              ))}
            </div>
            <p className="ai-assist-footnote">
              {subTools.find(([id]) => id === toolSection)?.[2]}
            </p>
          </div>
        )}
        <div hidden={tab !== 'tools' || toolSection === 'folders'}>
          {ai.vaultId && ai.isDesktop ? (
            <AssetAiLab
              ctx={ctx}
              ai={bound}
              selectedIds={selectedIds ?? []}
              visible={tab === 'tools' && toolSection !== 'folders'}
              section={toolSection === 'eval' ? 'eval' : 'rules'}
            />
          ) : (
            '请先在桌面端打开资产库。'
          )}
        </div>
        {tab === 'tools' && toolSection === 'folders' && (
          <AssetAiFolderMaintenance ai={bound} facets={facets} />
        )}
        {tab === 'review' && (
          <AssetAiReviewPanel
            ai={ai}
            entryId={reviewEntry?.id}
            entryTitle={reviewEntry?.title}
            organizeMode={ai.config.organizeMode}
            hasModel={configured}
            onEnableReview={() =>
              void save(
                { ...ai.config, organizeMode: 'review' },
                '已切换为「人工审核后整理」，后续识别素材时会在这里生成待审核建议。',
              )
            }
            onGoOverview={() => go('index')}
            onGoConfig={() => go('config')}
          />
        )}
        {tab === 'config' && (
          <AssetAiSettings
            ai={{ ...bound, probe: probedEndpoint === draft.endpoint ? ai.probe : null }}
            draft={draft}
            setDraft={setDraft}
            handleProbe={handleProbe}
            openAppManager={tools}
            handleSave={async () => {
              const first = !hasAiModel(ai.config);
              if ((await save(draft)) && first && hasAiModel(draft)) go('index');
            }}
          />
        )}
        {tab === 'index' &&
          (!ai.vaultId ? (
            <p>请先选择一个资产库，再查看它的索引状态。</p>
          ) : !ai.status && !ai.error && ai.isDesktop ? (
            <p role="status">正在读取当前资产库的设置和索引状态…</p>
          ) : !ai.status && ai.error && ai.isDesktop ? (
            <button className="archive-ai-mini-btn" type="button" onClick={() => void ai.refresh()}>
              重新读取索引状态
            </button>
          ) : !configured && !ai.status?.running && !ai.status?.resumable ? (
            <AssetAiSetup
              ai={bound}
              manual={() => go('config')}
              skip={onClose}
              tools={tools}
              save={save}
            />
          ) : (
            <AssetAiOverview
              ai={bound}
              review={() => go('review')}
              openConfig={() => go('config')}
              openFolderMaintenance={() => openTools('folders')}
              handleStart={handleStart}
              handleControl={handleControl}
              handleRollback={handleRollback}
              save={save}
            />
          ))}
      </div>
    </FloatingPanel>
  );
}
