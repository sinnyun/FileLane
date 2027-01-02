import type { Context } from 'cordis';
import { useEffect, useState } from 'react';
import {
  IPC_COMMANDS,
  type AssetAiPolicy,
  type AssetAiToolsResult,
  type AssetAiToolRow,
} from '@shared/protocol';
import type { AssetAiController } from '../logic/aiClient';
import { AssetSearchEvaluation } from './AssetSearchEvaluation';
import { AssetAiSelfTest, useSelfTestPending } from './AssetAiSelfTest';
import { canRunStage } from '../logic/aiAssistant';

type Group = AssetAiPolicy['groups'][number];
const group = (name = '', limit = 2, terms: string[] = [], description = ''): Group => ({
  name,
  limit,
  terms,
  description,
  minimum: 0.8,
});
const starter = [
  group('主体', 3, ['沙发=sofa=couch', '椅子=chair', '香水瓶', '人物'], '仅标注画面主要对象'),
  group('风格', 2, ['极简=极简主义', '北欧风', '复古', '现代简约'], '区分风格和物体'),
  group('行业', 1, ['家居', '美妆', '食品'], '没有明确依据时留空'),
  group('材质', 2, ['木质=木制=木材', '玻璃', '金属', '皮革']),
  group('构图', 2, ['居中构图', '左右分栏', '大面积留白', '俯视']),
  group('用途', 1, ['海报=poster', '包装设计', '产品展示', '界面设计']),
];
const clean = (values: string[]) => values.map((v) => v.trim()).filter(Boolean);
export function normalizePolicy(p: AssetAiPolicy): AssetAiPolicy {
  return {
    ...p,
    categories: clean(p.categories),
    excluded: clean(p.excluded),
    groups: p.groups.map((g) => ({
      ...g,
      name: g.name.trim(),
      description: g.description.trim(),
      terms: clean(g.terms),
    })),
  };
}

export function AssetAiLab({
  ctx,
  ai,
  selectedIds,
  visible,
  section = 'all',
}: {
  ctx: Context;
  ai: AssetAiController;
  selectedIds: string[];
  visible: boolean;
  section?: 'rules' | 'eval' | 'all';
}) {
  const [info, setInfo] = useState<AssetAiToolsResult>();
  const [draft, setDraft] = useState<AssetAiPolicy>();
  const [query, setQuery] = useState('');
  const [modelDraft, setModels] = useState<string>();
  const models = modelDraft ?? ai.config.imageModel;
  const [rows, setRows] = useState<AssetAiToolRow[]>([]);
  const [busy, setBusy] = useState(false);
  const selfTestPending = useSelfTestPending();
  const [message, setMessage] = useState('');
  const [retry, setRetry] = useState(0);
  const sampleKey = JSON.stringify(selectedIds);
  useEffect(() => {
    setRows([]);
  }, [sampleKey, ai.config.imageEmbeddingProtocol, ai.config.imageQueryPrefix]);
  const vaultId = ai.vaultId!;
  useEffect(() => {
    if (!visible) return;
    let live = true;
    setMessage('');
    void ctx.bridge
      .invoke(IPC_COMMANDS.ASSET_VAULT_AI_TOOLS, { vaultId, action: 'read' })
      .then((result) => {
        if (live) {
          setInfo(result);
          setDraft((old) => old ?? result.policy);
        }
      })
      .catch((e) => {
        if (live) setMessage(String(e));
      });
    return () => {
      live = false;
    };
  }, [visible, ctx, vaultId, retry, ai.status?.running]);
  if (!visible) return null;
  if (!draft || !info)
    return message ? (
      <p role="alert">
        {message}{' '}
        <button type="button" onClick={() => setRetry(retry + 1)}>
          重试
        </button>
      </p>
    ) : (
      <p role="status">正在读取词表…</p>
    );
  const policy = normalizePolicy(draft);
  const changed = JSON.stringify(info.policy) !== JSON.stringify(policy);
  const locked = busy || ai.busy || !!ai.status?.running || !!selfTestPending;
  const noSample = selectedIds.length < 1 || selectedIds.length > 12;
  const showRules = section === 'all' || section === 'rules';
  const showEval = section === 'all' || section === 'eval';

  const update = (part: Partial<AssetAiPolicy>) => {
    setDraft({ ...draft, ...part });
    setRows([]);
    setMessage('');
  };
  const patch = (i: number, part: Partial<Group>) =>
    update({ groups: draft.groups.map((g, j) => (i === j ? { ...g, ...part } : g)) });
  function imported(members: [string, string][]) {
    const groups = new Map<string, string[]>();
    for (const [name, tag] of members) groups.set(name, [...(groups.get(name) ?? []), tag]);
    return [...groups].map(([name, terms]) => group(name, 2, terms));
  }
  const run = async (action: 'save' | 'preview' | 'compare' | 'image' | 'reembed' | 'analyze') => {
    if (locked || (action !== 'save' && noSample)) return;
    setBusy(true);
    setMessage('');
    setRows([]);
    try {
      if (action === 'analyze') {
        if (changed || ai.config.organizeMode === 'search') return;
        const mode = ai.config.fullVisionModel ? 'full' : 'light';
        const operation =
          ai.config.organizeMode === 'review'
            ? '生成待审核建议'
            : '根据自动整理设置写入分组、标签或文件夹';
        if (
          !window.confirm(
            '使用已保存规则重新识别选中的 ' +
              selectedIds.length +
              ' 项素材并' +
              operation +
              '？将发送至 ' +
              ai.config.endpoint +
              '，可能更新旧 AI 结果。',
          )
        )
          return;
        const result = await ai.startIndex(mode, selectedIds, true);
        setMessage(result.running ? '选中项已开始处理' : result.message || '任务已完成');
      } else if (action === 'image' || action === 'reembed') {
        const model = action === 'image' ? ai.config.imageModel : ai.config.embeddingModel;
        if (
          !window.confirm(
            '仅为选中的 ' +
              selectedIds.length +
              ' 项更新索引？数据将发送至已保存的模型服务，使用 ' +
              model +
              '。',
          )
        )
          return;
        const result = await ai.startIndex(action, selectedIds, false);
        setMessage(result.running ? '选中项已开始处理' : result.message || '任务已完成');
      } else {
        const result = await ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_AI_TOOLS, {
          vaultId,
          action,
          ...(action === 'compare'
            ? { ids: selectedIds, query: query.trim(), models: clean(models.split('\n')) }
            : action === 'preview'
              ? { ids: selectedIds, policy }
              : { policy }),
        });
        if (action === 'save') {
          setInfo({ ...info, policy });
          setMessage('已保存到当前资产库。仅后续识别使用新规则。');
        } else setRows(result.rows ?? []);
      }
    } catch (e) {
      setMessage(String(e));
    } finally {
      setBusy(false);
    }
  };
  const button = (text: string, fn: () => void, disabled = false) => (
    <button
      type="button"
      className="archive-ai-mini-btn"
      disabled={locked || disabled}
      onClick={fn}
    >
      {text}
    </button>
  );
  return (
    <section className="archive-ai-form fl-asset-lab">
      <div className="ai-lab-summary">
        <strong>
          当前库 · {info.captions} 项有描述 · {info.missing} 项缺描述 · {info.sparse} 项缺少内容信息
        </strong>
        <span>
          文字向量 {ai.status?.counts?.embeddingReady ?? 0} · 图文检索可用索引 {info.aligned}
          （模型对齐效果需实测）
        </span>
      </div>

      {showRules && (
        <>
          <p className="ai-assist-footnote">
            整理词表（可选）：告诉 AI 优先从哪些分组、标签维度里选词，并统一别名（例如「沙发=sofa」）。不填写也能正常使用当前库已有标签。
          </p>
          <details open>
            <summary>整理规则{changed ? ' · 尚未保存' : ''}</summary>
            <p>
              每行一项。分组留空或不设标签维度时，沿用库内相应词表。别名用等号连接，如「沙发=sofa」。描述和搜索关键词可保留词表外的信息。
            </p>
            <fieldset disabled={locked}>
              <div className="fl-asset-lab-pair">
                <label>
                  允许的分组
                  <textarea
                    rows={3}
                    placeholder="每行一个分组名称，留空则沿用库内已有分组"
                    value={draft.categories.join('\n')}
                    onChange={(e) => update({ categories: e.target.value.split('\n') })}
                  />
                </label>
                <label>
                  排除的标签
                  <textarea
                    rows={3}
                    placeholder="不想被 AI 推荐的标签，每行一个"
                    value={draft.excluded.join('\n')}
                    onChange={(e) => update({ excluded: e.target.value.split('\n') })}
                  />
                </label>
              </div>
              {draft.groups.map((g, i) => (
                <details key={i}>
                  <summary>
                    {g.name || '新维度'} · {clean(g.terms).length} 词 · 最多 {g.limit} 个
                  </summary>
                  <label>
                    维度名称
                    <input
                      type="text"
                      value={g.name}
                      onChange={(e) => patch(i, { name: e.target.value })}
                    />
                  </label>
                  <label>
                    标注说明
                    <input
                      type="text"
                      value={g.description}
                      onChange={(e) => patch(i, { description: e.target.value })}
                    />
                  </label>
                  <div className="fl-asset-lab-pair">
                    <label>
                      每项上限
                      <input
                        type="number"
                        min={1}
                        max={30}
                        value={g.limit}
                        onChange={(e) => patch(i, { limit: Number(e.target.value) })}
                      />
                    </label>
                    <label>
                      最低置信度
                      <input
                        type="number"
                        min={0}
                        max={1}
                        step={0.05}
                        value={g.minimum}
                        onChange={(e) => patch(i, { minimum: Number(e.target.value) })}
                      />
                    </label>
                  </div>
                  <label>
                    标准标签及别名
                    <textarea
                      rows={4}
                      value={g.terms.join('\n')}
                      onChange={(e) => patch(i, { terms: e.target.value.split('\n') })}
                    />
                  </label>
                  {button('移除此维度', () =>
                    update({ groups: draft.groups.filter((_, j) => i !== j) }),
                  )}
                </details>
              ))}
              <div className="archive-ai-actions">
                {button(
                  '添加维度',
                  () => update({ groups: [...draft.groups, group()] }),
                  draft.groups.length >= 32,
                )}
                {!draft.groups.length &&
                  button('载入设计素材示例', () => update({ groups: starter }))}
                {!draft.groups.length &&
                  !!info.members?.length &&
                  button('导入库内标签组', () => update({ groups: imported(info.members ?? []) }))}
              </div>
              <label>
                <input
                  type="checkbox"
                  checked={draft.useExamples}
                  onChange={(e) => update({ useExamples: e.target.checked })}
                />{' '}
                向识别服务提供最多 3 张相似素材的已确认分组和标签，需要已有图片向量
              </label>
              <div className="archive-ai-actions">
                {button('保存规则', () => void run('save'), !changed)}
                {button(
                  '放弃修改',
                  () => {
                    setDraft(info.policy);
                    setRows([]);
                    setMessage('');
                  },
                  !changed,
                )}
                {button('预览选中项的候选标签', () => void run('preview'), noSample)}
                {button(
                  '按已保存规则重新识别所选',
                  () => void run('analyze'),
                  noSample ||
                    changed ||
                    ai.config.organizeMode === 'search' ||
                    !(ai.config.fullVisionModel || ai.config.lightVisionModel),
                )}
              </div>
            </fieldset>
          </details>
          <p className="ai-assist-footnote">
            当前在资产库已选 {selectedIds.length} 项（预览或小样本重标需选中 1–12 张图片）。预览只展示草稿效果，不会写入素材。
          </p>
        </>
      )}

      {showEval && (
        <>
          {section === 'eval' && (
            <p className="ai-assist-footnote">
              以下工具用于验证本机模型可用性、比较不同模型的搜索排序和排查漏搜，日常使用无需操作。
            </p>
          )}
          <AssetAiSelfTest ctx={ctx} ai={ai} locked={locked} />
          <details open={section === 'eval'}>
            <summary>对比模型与更新选中项</summary>
            <p className="ai-assist-footnote">
              当前已选 {selectedIds.length} 项（需在资产库选中 1–12 张图片）。仅在内存中对比排名，不改写已有索引。
            </p>
            <label>
              测试搜索词
              <input
                type="text"
                placeholder="木质客厅里的浅色沙发"
                disabled={busy}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setRows([]);
                }}
              />
            </label>
            <label>
              图文模型 ID（每行一个，最多 4 个）
              <textarea
                rows={3}
                disabled={busy}
                value={models}
                onChange={(e) => {
                  setModels(e.target.value);
                  setRows([]);
                }}
              />
            </label>
            <p>
              模型需已在本机服务中加载并支持文字和图片输入。使用模型设置中保存的图片向量接口格式与图文检索提示前缀。可留空，仅比较完整文本与短描述。请对照同一批素材的排名，跨模型分数不可直接比较。
            </p>
            {button('对比搜索结果', () => void run('compare'), noSample || !query.trim())}
            <p>在模型设置保存选定模型，再更新以下索引。只处理选中项，其他素材需另行补齐。</p>
            <div className="archive-ai-actions">
              {button(
                '更新所选图片向量',
                () => void run('image'),
                noSample || !canRunStage(ai.config, 'image'),
              )}
              {button(
                '更新所选文字向量',
                () => void run('reembed'),
                noSample || !canRunStage(ai.config, 'reembed'),
              )}
            </div>
          </details>
          <AssetSearchEvaluation ctx={ctx} config={ai.config} vaultId={vaultId} locked={locked} />
          <details>
            <summary>最近 30 条审核记录</summary>
            {!info.history?.length && <p>暂无记录</p>}
            {info.history?.map((h, i) => (
              <p key={i}>
                {new Date(h.createdAt).toLocaleString()} · {h.title} ·{' '}
                {h.action === 'reject' ? '拒绝' : '采纳'}
                {h.kind === 'tag' ? '标签' : h.kind === 'folder' ? '文件夹' : '分组'} ·{' '}
                {h.original !== h.value ? h.original + ' → ' : ''}
                {h.value}
              </p>
            ))}
          </details>
        </>
      )}

      {busy && <p role="status">处理中…</p>}
      {message && <p role="status">{message}</p>}
      {rows.map((r, i) => (
        <div key={i}>
          <strong>
            {r.title ?? r.model} {r.elapsed != null && r.elapsed + ' ms'}
          </strong>
          {r.error && <p>{r.error}</p>}
          {r.tags && (
            <p>{[r.category, ...r.tags].filter(Boolean).join(' · ') || '没有符合规则的候选'}</p>
          )}
          {!!r.examples?.length && <p>参考标注 {r.examples.join(' / ')}</p>}
          <ol>
            {(r.ranking ?? r.hits?.map(([title, score]) => title + ' · ' + score.toFixed(3)))?.map(
              (v, j) => (
                <li key={j}>{v}</li>
              ),
            )}
          </ol>
        </div>
      ))}
    </section>
  );
}
