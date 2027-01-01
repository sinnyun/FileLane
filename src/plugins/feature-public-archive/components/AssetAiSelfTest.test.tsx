import type { Context } from 'cordis';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_COMMANDS, type AssetAiSelfTestReport } from '@shared/protocol';
import { DEFAULT_AI_CONFIG, type AssetAiController } from '../logic/aiClient';
import { SELF_TEST_HISTORY_KEY, loadSelfTestHistory, sanitizeSelfTestReport, saveSelfTestHistory } from '../logic/selfTestHistory';
import { AssetAiSelfTest } from './AssetAiSelfTest';

const fixture = (mode: 'baseline' | 'model' = 'baseline', day = 1): AssetAiSelfTestReport => ({
  suiteVersion: 'fixture-v1', mode, startedAt: new Date(Date.UTC(2027, 0, day)).toISOString(), elapsedMs: 153,
  cases: [
    { id:'1',group:'关键词',title:'中文短语命中',status:'pass',elapsedMs:6,expected:'蓝金素材',actual:'蓝金素材' },
    { id:'2',group:'真实模型',title:'图文排序',status:mode === 'model' ? 'fail' : 'skip',elapsedMs:100,expected:'海报第一',actual:mode === 'model' ? '海报第三' : '基础测试不调用模型',detail:'fixture' },
  ], metrics:{ recall:0.5 }
});
const config = { ...DEFAULT_AI_CONFIG, embeddingModel: 'local-model' };
function controller(vaultId = 'v1', patch: Partial<AssetAiController> = {}) {
  return { vaultId, isDesktop:true, status:{vaultId,running:false,paused:false}, config,busy:false, ...patch } as unknown as AssetAiController;
}
const baseline = () => screen.getByRole('button',{name:'运行基础自测'});
const model = () => screen.getByRole('button',{name:'运行真实模型测试'});
function mount(invoke = vi.fn().mockResolvedValue(fixture()), ai = controller()) {
  const ctx = {bridge:{invoke}} as unknown as Context;
  const view = render(<AssetAiSelfTest ctx={ctx} ai={ai} locked={false} />);
  return {invoke,view,ctx};
}

beforeEach(() => localStorage.removeItem(SELF_TEST_HISTORY_KEY));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('embedded asset self tests', () => {
  it('only starts a baseline on explicit click and persists a scoped report', async () => {
    const {invoke} = mount();
    expect(invoke).not.toHaveBeenCalled();
    fireEvent.click(baseline());
    await screen.findByText('实测结果 · 基础自测');
    expect(invoke).toHaveBeenCalledExactlyOnceWith(IPC_COMMANDS.ASSET_VAULT_AI_SELF_TEST,{vaultId:'v1',mode:'baseline'});
    expect(screen.getByText('基础回归通过不代表模型语义准确率。')).toBeInTheDocument();
    expect(screen.getByText('基础测试不调用模型')).toBeInTheDocument();
    expect(loadSelfTestHistory()).toHaveLength(1);
    expect(localStorage.getItem(SELF_TEST_HISTORY_KEY)).not.toContain('vaultId');
  });

  it('blocks remote or missing model configuration but leaves baseline available', () => {
    const ai = controller('v1',{config:{...config,endpoint:'https://remote.invalid/v1'}});
    const {invoke,ctx,view} = mount(vi.fn(),ai);
    expect(model()).toBeDisabled();
    expect(baseline()).toBeEnabled();
    expect(screen.getByText(/非本机模型服务/)).toBeInTheDocument();
    view.rerender(<AssetAiSelfTest ctx={ctx} ai={controller('v1',{config:DEFAULT_AI_CONFIG})} locked={false} />);
    expect(model()).toBeDisabled();
    expect(screen.getByText(/尚未配置模型/)).toBeInTheDocument();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('refuses live or paused production indexing and unknown status', () => {
    const ai = controller('v1',{status:{vaultId:'v1',running:true,paused:true} as AssetAiController['status']});
    const {invoke,ctx,view} = mount(vi.fn(),ai);
    expect(baseline()).toBeDisabled();
    expect(model()).toBeDisabled();
    expect(screen.getByText(/结束生产索引任务/)).toBeInTheDocument();
    view.rerender(<AssetAiSelfTest ctx={ctx} ai={controller('v1',{status:null})} locked={false} />);
    expect(baseline()).toBeDisabled();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('confirms real model invocation, suppresses a duplicate, and reports actual failure', async () => {
    let finish!: (r: AssetAiSelfTestReport) => void;
    const invoke = vi.fn().mockReturnValue(new Promise<AssetAiSelfTestReport>(resolve => { finish=resolve; }));
    const confirm = vi.spyOn(window,'confirm').mockReturnValueOnce(false).mockReturnValue(true);
    mount(invoke);
    fireEvent.click(model());
    expect(invoke).not.toHaveBeenCalled();
    fireEvent.click(model());
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(invoke).toHaveBeenCalledExactlyOnceWith(IPC_COMMANDS.ASSET_VAULT_AI_SELF_TEST,{vaultId:'v1',mode:'model'});
    expect(screen.getByLabelText('测试进行中')).toBeInTheDocument();
    expect(model()).toBeDisabled();
    expect(baseline()).toBeDisabled();
    fireEvent.click(baseline());
    expect(invoke).toHaveBeenCalledTimes(1);
    await act(async()=>finish(fixture('model')));
    await screen.findByText('实测结果 · 真实模型测试');
    expect(screen.getByText('海报第三')).toBeInTheDocument();
    expect(screen.getByText(/失败 · 100 ms/)).toBeInTheDocument();
  });

  it('does not show an old response after switching vaults and allows manual history review', async () => {
    let finish!: (r: AssetAiSelfTestReport) => void;
    const invoke = vi.fn().mockReturnValue(new Promise<AssetAiSelfTestReport>(resolve => { finish=resolve; }));
    const {ctx,view} = mount(invoke);
    fireEvent.click(baseline());
    view.rerender(<AssetAiSelfTest ctx={ctx} ai={controller('v2')} locked={false} />);
    await act(async()=>finish(fixture()));
    expect(screen.queryByText('实测结果 · 基础自测')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:/历史记录/}));
    const history = screen.getByRole('region',{name:'测试历史'});
    const saved=within(history).getByRole('button',{name:/基础自测/});
    fireEvent.click(saved);
    expect(screen.getByText('历史报告 · 非本次运行')).toBeInTheDocument();
    expect(screen.getByText('实测结果 · 基础自测')).toBeInTheDocument();
  });

  it('reports bridge failure accurately, unlocks, and retries without fictional result', async () => {
    const invoke=vi.fn().mockRejectedValueOnce(new Error('本机服务未响应')).mockResolvedValueOnce(fixture());
    mount(invoke);
    fireEvent.click(baseline());
    await screen.findByRole('alert');
    expect(screen.getByText('本机服务未响应')).toBeInTheDocument();
    expect(loadSelfTestHistory()).toHaveLength(0);
    await waitFor(()=>expect(baseline()).toBeEnabled());
    fireEvent.click(baseline());
    await screen.findByText('实测结果 · 基础自测');
    expect(loadSelfTestHistory()).toHaveLength(1);
  });

  it('retains at most eight valid reports and strips extra command/config fields', () => {
    for (let day=1;day<=10;day++) saveSelfTestHistory(fixture('baseline',day));
    expect(loadSelfTestHistory().map(x=>x.startedAt)).toEqual(Array.from({length:8},(_,i)=>fixture('baseline',10-i).startedAt));
    const clean=sanitizeSelfTestReport({...fixture(),apiKey:'private',vaultId:'real',cases:fixture().cases.map(c=>({...c,sourcePath:'private'}))});
    expect(clean).not.toBeNull();
    expect(JSON.stringify(clean)).not.toContain('private');
    expect(sanitizeSelfTestReport({...fixture(),cases:[fixture().cases[0],fixture().cases[0]]})).toBeNull();
    localStorage.setItem(SELF_TEST_HISTORY_KEY,'invalid');
    expect(loadSelfTestHistory()).toEqual([]);
  });
});
