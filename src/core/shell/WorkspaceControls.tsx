import { ChevronDownIcon, PanelRightCloseIcon, PanelRightIcon } from '@shared/icons';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import './WorkspaceControls.css';

export function FrameInterval() {
  const [ms, setMs] = useState<number>();
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let start = 0,
      frames = 0,
      id = 0;
    function sample(now: number) {
      if (!start) start = now;
      else frames++;
      if (now - start >= 1000) {
        if (ref.current?.offsetWidth) setMs((now - start) / frames);
        start = now;
        frames = 0;
      }
      id = requestAnimationFrame(sample);
    }
    function reset() {
      start = frames = 0;
    }
    document.addEventListener('visibilitychange', reset);
    id = requestAnimationFrame(sample);
    return () => {
      cancelAnimationFrame(id);
      document.removeEventListener('visibilitychange', reset);
    };
  }, []);
  return (
    <span ref={ref} title="最近一秒的平均画面刷新间隔（毫秒/帧）">
      帧间隔 {ms?.toFixed(1) ?? '—'} ms
    </span>
  );
}

export function CommandMenu({
  label,
  children,
  popover,
}: {
  label: string;
  children: ReactNode;
  popover?: boolean;
}) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    function close(e: PointerEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) ref.current.open = false;
    }
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, []);
  return (
    <details
      className="fl-command-menu"
      ref={ref}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.currentTarget.open = false;
          e.currentTarget.querySelector('summary')?.focus();
        }
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false;
      }}
    >
      <summary className="fl-btn">{label} <ChevronDownIcon size={14} /></summary>
      <div
        className={popover ? 'fl-command-popover' : undefined}
        onClick={(e) => {
          if (popover) return;
          if ((e.target as Element).closest('button') && ref.current) ref.current.open = false;
        }}
      >
        {children}
      </div>
    </details>
  );
}

// The adjacent panel owns its size. Pointer moves only update layout, never the canvas React tree.
export function Splitter({ side, label }: { side: 'left' | 'right' | 'bottom'; label: string }) {
  const vertical = side !== 'bottom';
  const sign = side === 'left' ? 1 : -1;
  const drag = useRef({ origin: 0, size: 0 });
  const panel = (el: HTMLElement) =>
    (side === 'left' ? el.previousElementSibling : el.nextElementSibling) as HTMLElement;
  const measure = (el: HTMLElement) => (vertical ? panel(el).offsetWidth : panel(el).offsetHeight);
  function resize(el: HTMLElement, size: number) {
    const container = el.parentElement!;
    const max = vertical ? container.clientWidth * 0.38 : container.clientHeight - 126;
    container.style.setProperty(
      '--fl-size-' + side,
      Math.min(max, Math.max(vertical ? 210 : 110, size)) + 'px',
    );
  }
  return (
    <div
      className="fl-split-handle"
      role="separator"
      tabIndex={0}
      aria-label={label}
      title={label + ' · 双击恢复默认'}
      aria-orientation={vertical ? 'vertical' : 'horizontal'}
      onDoubleClick={(e) =>
        e.currentTarget.parentElement?.style.removeProperty('--fl-size-' + side)
      }
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { origin: vertical ? e.clientX : e.clientY, size: measure(e.currentTarget) };
      }}
      onPointerMove={(e) => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        resize(
          e.currentTarget,
          drag.current.size + sign * ((vertical ? e.clientX : e.clientY) - drag.current.origin),
        );
      }}
      onKeyDown={(e) => {
        const delta = (vertical ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown']).indexOf(
          e.key,
        );
        if (delta < 0) return;
        e.preventDefault();
        resize(e.currentTarget, measure(e.currentTarget) + sign * (delta ? 16 : -16));
      }}
    />
  );
}

export function RailToggle({
  side,
  label,
  open,
  onToggle,
  className,
}: {
  side: 'left' | 'right';
  label: string;
  open: boolean;
  onToggle: () => void;
  className?: string;
}) {
  const action = (open ? '收起' : '展开') + label;
  const Icon = open ? PanelRightCloseIcon : PanelRightIcon;
  return (
    <button
      type="button"
      className={className}
      onClick={onToggle}
      title={action}
      aria-label={action}
      aria-expanded={open}
    >
      <span
        style={{ display: 'inline-flex', transform: side === 'left' ? 'scaleX(-1)' : undefined }}
      >
        <Icon size={14} />
      </span>
    </button>
  );
}
