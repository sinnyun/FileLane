import { CheckIcon, FolderIcon, SettingsIcon, TrashIcon, XIcon } from '@shared/icons';
import { useState, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import type { FolderInferencePolicy, FolderRule, WorkStage } from '@shared/domain';
import {
  POLICY_LABELS,
  WORK_STAGE_LABELS,
  type ProjectIntelligenceApi,
} from '../types';

const STAGE_OPTIONS: WorkStage[] = [
  'reference',
  'client',
  '3d',
  'render',
  'design',
  'proposal',
  'production',
  'order',
  'archive',
  'other',
];

const POLICY_OPTIONS: Array<{ value: FolderInferencePolicy; desc: string }> = [
  { value: 'full', desc: '自动发现物料、串演化链、折叠旧版与提醒复核' },
  { value: 'passive', desc: '不主动建新物料，保留角色，可被动关联已有物料与折图集' },
  { value: 'ignore', desc: '完全跳过推断，仅作为纯浏览目录' },
];

export interface FolderRuleModalProps {
  ctx: Context;
}

export function FolderRuleModal({ ctx }: FolderRuleModalProps) {
  const api = (() => {
    try {
      return ctx.get('projectIntelligence') as ProjectIntelligenceApi | undefined;
    } catch {
      return undefined;
    }
  })();

  useSyncExternalStore(
    (listener) => (api ? api.subscribe(listener) : () => {}),
    () => (api ? api.getRevision() : 0),
  );

  const target = api?.getRuleModalTarget() ?? null;
  if(!api || !target)return null;
  return <RuleForm key={target.folderAbsPath} api={api} target={target}/>;
}

function RuleForm({api,target}:{api:ProjectIntelligenceApi;target:NonNullable<ReturnType<ProjectIntelligenceApi['getRuleModalTarget']>>}){

  const currentView = target && api ? api.getFolderView(target.folderAbsPath) : null;
  const existingOverride =
    target && api
      ? api
          .getConfig()
          .folderRules.find(
            (r) =>
              r.pattern.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').toLowerCase() ===
              target.folderRelPath.toLowerCase(),
          )
      : undefined;

  const [stage, setStage] = useState<WorkStage>(existingOverride?.stage ?? currentView?.stage ?? 'other');
  const [inference, setInference] = useState<FolderInferencePolicy>(existingOverride?.inference ?? currentView?.policy ?? 'full');
  const [collapseSequence, setCollapseSequence] = useState(existingOverride?.collapseSequence ?? ['render','3d','proposal'].includes(currentView?.stage ?? ''));

  const pattern = target.folderRelPath || target.title;
  const draftRule: FolderRule = {
    pattern,
    stage,
    inference,
    collapseSequence,
  };

  const handleApplyProject = async () => {
    await api.applyFolderRuleForProject(draftRule);
    api.closeRuleModal();
  };

  const handleApplyGlobal = async () => {
    const baseName = target.title.trim() || pattern;
    await api.applyFolderRuleAsGlobalDefault({
      pattern: baseName,
      stage,
      inference,
      collapseSequence,
    });
    api.closeRuleModal();
  };

  const handleClearOverride = async () => {
    await api.clearFolderRuleOverride(pattern);
    api.closeRuleModal();
  };

  return (
    <div
      className="fl-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="文件夹规则设置"
      onClick={() => api.closeRuleModal()}
    >
      <div
        className="fl-modal"
        style={{ width: 420, maxWidth: '92vw', padding: 18 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <div>
            <h3 style={{ margin: 0, fontSize: 15 }}><SettingsIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />文件夹规则 · {target.title}</h3>
            <div style={{ fontSize: 11, opacity: 0.65, marginTop: 2 }}>
              {pattern}
            </div>
          </div>
          <button type="button" className="fl-toolbar-btn" onClick={() => api.closeRuleModal()}><XIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
            关闭
          </button>
        </div>

        <label style={{ display: 'block', fontSize: 12, marginBottom: 10 }}><FolderIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
          <span style={{ display: 'block', marginBottom: 4, opacity: 0.85 }}>自带角色（阶段属性）</span>
          <select
            value={stage}
            onChange={(e) => setStage(e.target.value as WorkStage)}
            style={{
              width: '100%',
              padding: '6px 8px',
              borderRadius: 6,
              background: 'var(--fl-surface-2, #1f2430)',
              color: 'inherit',
              border: '1px solid var(--fl-border, rgba(255,255,255,0.14))',
            }}
          >
            {STAGE_OPTIONS.map((opt) => (
              <option key={opt} value={opt}>
                {WORK_STAGE_LABELS[opt]}
              </option>
            ))}
          </select>
        </label>

        <div style={{ marginBottom: 10 }}>
          <div style={{ fontSize: 12, marginBottom: 4, opacity: 0.85 }}>推断策略</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {POLICY_OPTIONS.map((opt) => (
              <label
                key={opt.value}
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 8,
                  padding: '6px 8px',
                  borderRadius: 6,
                  cursor: 'pointer',
                  border:
                    inference === opt.value
                      ? '1px solid var(--fl-accent, #60a5fa)'
                      : '1px solid var(--fl-border, rgba(255,255,255,0.1))',
                  background:
                    inference === opt.value
                      ? 'rgba(96, 165, 250, 0.12)'
                      : 'transparent',
                }}
              >
                <input
                  type="radio"
                  name="folder-inference-policy"
                  checked={inference === opt.value}
                  onChange={() => setInference(opt.value)}
                  style={{ marginTop: 2 }}
                />
                <span>
                  <strong style={{ fontSize: 12 }}>{POLICY_LABELS[opt.value]}</strong>
                  <span style={{ display: 'block', fontSize: 11, opacity: 0.7 }}>{opt.desc}</span>
                </span>
              </label>
            ))}
          </div>
        </div>

        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, marginBottom: 16, cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={collapseSequence}
            onChange={(e) => setCollapseSequence(e.target.checked)}
          />
          <span>自动把连号图片折成图集（≥5 张）</span>
        </label>

        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
          <div>
            {existingOverride ? (
              <button type="button" className="fl-toolbar-btn" onClick={() => void handleClearOverride()}><TrashIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
                清除覆盖
              </button>
            ) : null}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="fl-toolbar-btn" onClick={() => void handleApplyGlobal()}><SettingsIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
              设为全局默认
            </button>
            <button type="button" className="fl-toolbar-btn is-active" onClick={() => void handleApplyProject()}><CheckIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
              应用到此项目
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
