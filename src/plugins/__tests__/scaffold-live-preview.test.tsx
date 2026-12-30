import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Context } from 'cordis';
import { IPC_COMMANDS, type TraceDrawBatchGenerateRow } from '@shared/protocol';
import { BatchLivePreview, previewCanImpose } from '../feature-project-scaffold/components/BatchLivePreview';

const oldImage = 'data:image/png;base64,T0xE';
const obsoleteImage = 'data:image/png;base64,U1RBTEU=';
const newImage = 'data:image/png;base64,TkVX';
const grid = { columns: 1, gapX: 3, gapY: 4, margin: 5 };

const row = (id: string, values = { 姓名: id }): TraceDrawBatchGenerateRow => ({
  id, layout:'archive', enabled:true, outputName:id, outputFormat:'tracedraw',
  templatePath:'D:/fixtures/table.tdraw', groupName:'TPL_桌卡', targetSubdir:'', values,
});
const next = async (ms = 250) => {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
};
const deferred = () => {
  let resolve!: (url: string) => void;
  const promise = new Promise<string>(r => { resolve = r; });
  return { resolve, promise };
};
const setup = (rows: TraceDrawBatchGenerateRow[] = [row('p1')], selectedId = 'p1', automatic = false) => {
  const invoke = vi.fn();
  const props = {
    ctx: { bridge: { invoke } } as unknown as Context, grid, automatic, setAutomatic: vi.fn(), updateGrid: vi.fn(),
    selectedId, rows,
  };
  const ui = render(<BatchLivePreview {...props}/>);
  return { props, ui, invoke };
};
beforeEach(() => vi.useFakeTimers());
afterEach(() => { cleanup(); vi.useRealTimers(); });

it('automatically debounces real single PNG proof, keeps prior image and drops obsolete completions while waiting', async () => {
  const { props, ui, invoke } = setup();
  const oldJob = deferred(); const newJob = deferred();
  invoke.mockResolvedValueOnce(oldImage).mockReturnValueOnce(oldJob.promise).mockReturnValueOnce(newJob.promise);
  await next(249);
  expect(invoke).not.toHaveBeenCalled();
  await next(1);
  expect(invoke).toHaveBeenCalledWith(IPC_COMMANDS.TRACEDRAW_PREVIEW_LAYOUT, { rows: [row('p1')] });
  expect(screen.getByRole('img', {name:'TraceDraw 实际预览'})).toHaveAttribute('src', oldImage);

  ui.rerender(<BatchLivePreview {...props} rows={[row('p1',{姓名:'草稿'})]}/>);
  expect(screen.getByText('更新中 · 显示上次校样')).toBeVisible();
  await next();
  expect(invoke).toHaveBeenCalledTimes(2);
  ui.rerender(<BatchLivePreview {...props} rows={[row('p1',{姓名:'草稿2'})]}/>);
  await next(80);
  ui.rerender(<BatchLivePreview {...props} rows={[row('p1',{姓名:'最终'})]}/>);
  await next();
  // Native renders are serialized; intermediate states do not start another process.
  expect(invoke).toHaveBeenCalledTimes(2);
  await act(async () => oldJob.resolve(obsoleteImage));
  expect(invoke).toHaveBeenCalledTimes(3);
  expect(invoke).toHaveBeenLastCalledWith(IPC_COMMANDS.TRACEDRAW_PREVIEW_LAYOUT, {rows:[row('p1',{姓名:'最终'})]});
  expect(screen.getByRole('img')).toHaveAttribute('src', oldImage);
  await act(async () => newJob.resolve(newImage));
  expect(screen.getByRole('img')).toHaveAttribute('src', newImage);
  expect(screen.queryByText('更新中 · 显示上次校样')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'放大预览'}));
  expect(screen.getByRole('button',{name:'适应画布'})).toHaveTextContent('125%');
  fireEvent.click(screen.getByRole('button',{name:'适应画布'}));
  expect(screen.getByRole('button',{name:'适应画布'})).toHaveTextContent('100%');
});

it('single mode previews an unenabled selected row; sheet mode only requests enabled compatible rows and applies automatic columns',async () => {
  const rows = [row('p1'), row('p2'), {...row('p3'), enabled:false}];
  const {props,invoke} = setup(rows,'p3',true);
  invoke.mockResolvedValue(oldImage);
  expect(props.updateGrid).toHaveBeenCalledWith({columns:2});
  await next();
  expect(invoke).toHaveBeenCalledWith(IPC_COMMANDS.TRACEDRAW_PREVIEW_LAYOUT,{rows:[row('p3')]});
  fireEvent.click(screen.getByRole('button',{name:'整页预览'}));
  await next();
  expect(invoke).toHaveBeenLastCalledWith(IPC_COMMANDS.TRACEDRAW_PREVIEW_LAYOUT,{rows:rows.slice(0,2),grid:{...grid,columns:2}});
  const summary = screen.getByLabelText('拼版设置');
  expect(summary.closest('details')).not.toHaveAttribute('open');
  // The number control reflects actual automatic columns and is not editable when automatic is on.
  expect(screen.getByLabelText('列数')).toBeDisabled();
  expect(screen.getByLabelText('列数')).toHaveValue(2);
  fireEvent.click(screen.getByLabelText('自动列数'));
  expect(props.setAutomatic).toHaveBeenCalledWith(false);
});

it('rejects incompatible sheet composition, surfaces real errors and supports retry',async () => {
  const {props,ui,invoke} = setup([row('p1'),{ ...row('p2'), templatePath:'different.tdraw' }]);
  expect(screen.getByRole('button',{name:'整页预览'})).toBeDisabled();
  expect(previewCanImpose(props.rows)).toBe(false);
  invoke.mockRejectedValueOnce(new Error('TraceDraw 渲染失败')).mockResolvedValueOnce(newImage);
  await next();
  expect(screen.getByRole('alert')).toHaveTextContent('TraceDraw 渲染失败');
  fireEvent.click(screen.getByRole('button',{name:'重试'}));
  await next();
  expect(screen.getByRole('img')).toHaveAttribute('src',newImage);
  ui.rerender(<BatchLivePreview {...props} selectedId="missing"/>);
  expect(screen.queryByRole('img')).not.toBeInTheDocument();
  await next();
  expect(invoke).toHaveBeenCalledTimes(2);
});
