import { act, cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { middleEllipsis } from './middleEllipsisText';
import { MiddleEllipsis } from './MiddleEllipsis';

const seg = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const measure = (text:string) => [...seg.segment(text)].reduce((sum, value) =>
  sum + (/^[ -~]$/.test(value.segment) ? 1 : 2), 0);
const filename = '华为火花奖 KV-修改时间-修改文字间隙-川大.jpg';

afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();vi.useRealTimers();});
it('preserves unshortened names if they fit and dynamically retains middle gaps with the actual width',()=>{
  expect(middleEllipsis(filename,measure(filename),measure)).toBe(filename);
  const wide=middleEllipsis(filename,24,measure),narrow=middleEllipsis(filename,14,measure);
  expect(wide).toContain('…');expect(wide).toMatch(/^华为/);expect(wide).toMatch(/川大\.jpg$/);
  expect(narrow).toMatch(/^华/);expect(narrow).toMatch(/\.jpg$/);
  expect(wide).not.toBe(narrow);expect(measure(wide)).toBeLessThanOrEqual(24);expect(measure(narrow)).toBeLessThanOrEqual(14);
  expect(middleEllipsis(filename,6,measure)).toBe('….jpg');
});
it('never breaks Unicode graphemes, emoji, combining forms or useful compound extensions',()=>{
  const name='👩🏽‍💻-组合名字-e\u0301-🇨🇳-末尾.png';
  const short=middleEllipsis(name,17,measure);
  expect(short.startsWith('👩🏽‍💻')).toBe(true);
  expect(short.endsWith('.png')).toBe(true);
  expect(short).not.toMatch(/\uFFFD/);expect(measure(short)).toBeLessThanOrEqual(17);
  const archive='一份重要设计压缩归档.tar.gz';
  expect(middleEllipsis(archive,15,measure)).toMatch(/\.tar\.gz$/);
  expect(middleEllipsis('a',1,()=>2)).toBe('');
});
it('one observer remeasures visual text on actual width changes while title and accessible names remain full',()=>{
  vi.useFakeTimers();
  let notify: ResizeObserverCallback | undefined;
  const observed=new Set<Element>();
  class Observer {
    constructor(fn:ResizeObserverCallback){notify=fn;}
    observe(el:Element){observed.add(el);}
    unobserve(el:Element){observed.delete(el);}
    disconnect(){observed.clear();}
  }
  const canvas={font:'',measureText:(text:string)=>({width:measure(text)})};
  const create=vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockImplementation(()=>canvas as never);
  vi.stubGlobal('ResizeObserver',Observer);
  const ui=render(<div><MiddleEllipsis text={filename} className="filename"/><MiddleEllipsis text="短名.jpg"/></div>);
  const first=ui.container.querySelector<HTMLElement>('.filename')!;
  const second=ui.container.querySelectorAll<HTMLElement>('.fl-middle-ellipsis')[1]!;
  expect(observed.size).toBe(2);
  const resize=(el:Element,width:number)=>{
    act(()=>{notify?.([{target:el,contentRect:{width}} as ResizeObserverEntry],{} as ResizeObserver);vi.advanceTimersByTime(40);});
  };
  resize(first,24);resize(second,40);
  expect(first.textContent).toContain('…');expect(first.textContent).toMatch(/川大\.jpg$/);
  expect(first.title).toBe(filename);expect(first).toHaveAttribute('aria-label',filename);
  expect(second.textContent).toBe('短名.jpg');
  const previous=first.textContent;
  resize(first,14);expect(first.textContent).not.toBe(previous);
  resize(first,100);expect(first.textContent).toBe(filename);
  expect(create).toHaveBeenCalledTimes(1);ui.unmount();expect(observed.size).toBe(0);
});
