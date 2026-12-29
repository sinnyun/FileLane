import { MoreHorizontalIcon, XIcon, EyeIcon, SettingsIcon, LinkIcon, ChevronUpIcon, ExternalLinkIcon } from '@shared/icons';
import { MiddleEllipsis } from '@shared/MiddleEllipsis';
import { useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';

type Props = {
  id: string;
  title: string;
  nested: boolean;
  focused: boolean;
  onFocus: (event: MouseEvent<HTMLButtonElement>) => void;
  onRemove: () => void;
  roleAction?: {label:string; run:()=>void};
  relationAction?: {label:string; run:()=>void};
};

/** This is a disclosure, not an alternate canvas toolbar. Only the open menu
 * mounts in screen space; the file grid stays in the original world viewport. */
export function WorkbenchPaneMenu({ id, title, nested, focused, onFocus, onRemove, roleAction, relationAction }: Props) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const closeAndReturn = () => { setOpen(false); trigger.current?.focus({ preventScroll: true }); };
  useLayoutEffect(() => {
    if (!open || !trigger.current || !panel.current) return;
    const anchor = trigger.current.getBoundingClientRect();
    const box = panel.current.getBoundingClientRect();
    const maxX = Math.max(6, window.innerWidth - box.width - 6);
    const maxY = Math.max(6, window.innerHeight - box.height - 6);
    const below = anchor.bottom + 5;
    panel.current.style.left = Math.max(6, Math.min(maxX, anchor.right - box.width)) + 'px';
    panel.current.style.top = Math.max(6, Math.min(maxY, below <= maxY ? below : anchor.top - box.height - 5)) + 'px';
    panel.current.querySelector('button')?.focus({ preventScroll: true });
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const dismissOutside = (e: Event) => {
      if (!(e.target instanceof Node) || panel.current?.contains(e.target) || trigger.current?.contains(e.target)) return;
      setOpen(false);
    };
    const dismiss = () => setOpen(false);
    document.addEventListener('pointerdown', dismissOutside, true);
    document.addEventListener('focusin', dismissOutside, true);
    document.addEventListener('wheel', dismissOutside, { capture: true, passive: true });
    window.addEventListener('resize', dismiss);
    window.addEventListener('blur', dismiss);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside, true);
      document.removeEventListener('focusin', dismissOutside, true);
      document.removeEventListener('wheel', dismissOutside, true);
      window.removeEventListener('resize', dismiss);
      window.removeEventListener('blur', dismiss);
    };
  }, [open]);
  return <>
    <button ref={trigger} type="button" className="fl-rf-folder-mode-btn fl-wb-more nodrag nopan"
      data-workbench-actions={id} title={'分区操作 · ' + title} aria-label={'分区操作 ' + title}
      aria-expanded={open} aria-haspopup="dialog" aria-controls={open ? panelId : undefined}
      onPointerDown={e => e.stopPropagation()} onMouseDown={e => e.stopPropagation()}
      onClick={e => { e.stopPropagation(); setOpen(!open); }}>
      <MoreHorizontalIcon size={18} />
    </button>
    {open && createPortal(<div ref={panel} id={panelId} role="dialog" aria-label={title + ' 分区操作'}
      className="fl-wb-pane-menu nodrag nopan nowheel" data-workbench-menu={id}
      onPointerDown={e => e.stopPropagation()} onMouseDown={e => e.stopPropagation()}
      onDoubleClick={e => e.stopPropagation()} onClick={e => e.stopPropagation()}
      onKeyDown={e => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeAndReturn(); }
        // Contain menu commands instead of applying canvas shortcuts to the selected file.
        else if (e.key === 'Tab') {
          const buttons = panel.current?.querySelectorAll('button');
          if (buttons && ((e.shiftKey && document.activeElement === buttons[0]) ||
              (!e.shiftKey && document.activeElement === buttons[buttons.length-1]))) {
            e.preventDefault(); closeAndReturn();
          }
        } else { e.stopPropagation(); }
      }}>
      <MiddleEllipsis className="fl-wb-menu-label" text={title}/>
      <button type="button" aria-label={focused ? '退出聚焦' : '聚焦'}
        onClick={event => { closeAndReturn(); onFocus(event); }}>{focused ? <XIcon size={14} aria-hidden="true" />: <EyeIcon size={14} aria-hidden="true" />}{focused ? '退出聚焦' : '聚焦此分区'}</button>
      {[roleAction,relationAction].map(action=>action?<button type="button" key={action.label} onClick={()=>{closeAndReturn();action.run();}}>{action === roleAction ? <SettingsIcon size={14} aria-hidden="true" />: <LinkIcon size={14} aria-hidden="true" />}{action.label}</button>:null)}
      <button type="button" aria-label={'移出主容器 ' + title}
        title={nested ? '收起后可重新展开' : '保留原文件和文件关系'}
        onClick={() => { closeAndReturn(); onRemove(); }}>{nested ? <ChevronUpIcon size={14} aria-hidden="true" />: <ExternalLinkIcon size={14} aria-hidden="true" />}{nested ? '收起子目录' : '移出主容器'}</button>
    </div>, document.body)}
  </>;
}