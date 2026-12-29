import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, within } from '@testing-library/react';
import { WorkbenchPaneMenu } from './WorkbenchPaneMenu';

afterEach(cleanup);
const setup=(nested=false)=>{
  const onFocus=vi.fn(),onRemove=vi.fn(),onRelation=vi.fn(),onRole=vi.fn();
  const view=render(<WorkbenchPaneMenu id="a" title="设计" nested={nested} focused={false}
    onFocus={onFocus} onRemove={onRemove} roleAction={{label:'角色：设计',run:onRole}}
    relationAction={{label:'查看文件关联（2 对）',run:onRelation}}/>);
  const trigger=view.getByRole('button',{name:'分区操作 设计'});
  return {view,onFocus,onRemove,onRelation,onRole,trigger};
};
it('opens in screen space, focuses its first button, then returns focus on Escape without acting',()=>{
  const {view,trigger,onFocus,onRemove}=setup();
  fireEvent.click(trigger);
  const dialog=view.getByRole('dialog',{name:'设计 分区操作'});
  expect(dialog.parentElement).toBe(document.body);
  expect(document.activeElement).toBe(within(dialog).getByRole('button',{name:'聚焦'}));
  expect(trigger.getAttribute('aria-expanded')).toBe('true');
  fireEvent.keyDown(document.activeElement!,{key:'Escape'});
  expect(view.queryByRole('dialog')).toBeNull();expect(document.activeElement).toBe(trigger);
  expect(onFocus).not.toHaveBeenCalled();expect(onRemove).not.toHaveBeenCalled();
});
it('keeps relation/role commands reachable in overview and nested removal separate from focus',()=>{
  const {view,trigger,onFocus,onRemove,onRole,onRelation}=setup(true);
  for (const [label,fn] of [['角色：设计',onRole],['查看文件关联（2 对）',onRelation],['聚焦',onFocus],['移出主容器 设计',onRemove]] as const){
    fireEvent.click(trigger);const action=within(view.getByRole('dialog')).getByRole('button',{name:label});
    if(fn===onRemove)expect(action.textContent).toBe('收起子目录');
    fireEvent.click(action);expect(fn).toHaveBeenCalledTimes(1);expect(view.queryByRole('dialog')).toBeNull();
  }
});
it('outside press and viewport wheel dismiss without transferring or opening a file',()=>{
  const {view,trigger,onFocus,onRemove}=setup();
  fireEvent.click(trigger);fireEvent.pointerDown(document.body);
  expect(view.queryByRole('dialog')).toBeNull();
  fireEvent.click(trigger);fireEvent.wheel(document.body);
  expect(view.queryByRole('dialog')).toBeNull();expect(onFocus).not.toHaveBeenCalled();expect(onRemove).not.toHaveBeenCalled();
});