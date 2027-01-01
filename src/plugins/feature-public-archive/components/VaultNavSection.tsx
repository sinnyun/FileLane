import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { FILE_BROWSER_DRAG_MIME } from '@core/file-browser';
import { ChevronDownIcon, ChevronRightIcon } from '@shared/icons';
import './VaultNavSection.css';

const sections = ['status', 'sources', 'folders', 'smart', 'categories', 'tags'] as const;
type SectionId = (typeof sections)[number];

export function useVaultNavSections(desktop: boolean) {
  const key = 'filelane.archive.nav-section.v1.' + (desktop ? 'desktop' : 'local');
  const [current, setCurrent] = useState<SectionId | null>(() => {
    try {
      const saved = localStorage.getItem(key);
      if (saved === 'closed') return null;
      if (sections.some(id => id === saved) && (desktop || saved === 'categories' || saved === 'tags')) {
        return saved as SectionId;
      }
    } catch { /* Navigation also works without persistent storage. */ }
    return desktop ? 'sources' : 'categories';
  });
  const choose = (next: SectionId | null) => {
    setCurrent(next);
    try { localStorage.setItem(key, next ?? 'closed'); } catch { /* session-only */ }
  };
  return { current, choose };
}

type Props = {
  id: SectionId;
  nav: ReturnType<typeof useVaultNavSections>;
  label: string;
  count?: number;
  filtered?: boolean;
  actions?: ReactNode;
  tools?: ReactNode;
  children: ReactNode;
};

export function VaultNavSection({ id, nav, label, count, filtered, actions, tools, children }: Props) {
  const control = useId();
  const open = nav.current === id;
  const scroll = useRef<HTMLDivElement>(null);
  const position = useRef(0);
  useLayoutEffect(() => {
    if (open && scroll.current) scroll.current.scrollTop = position.current;
  }, [open]);

  return (
    <section className="fl-vault-nav-section" data-open={open} data-filtered={!!filtered}>
      <div className="fl-vault-nav-heading"
        onDragEnter={e => {
          const types = e.dataTransfer.types;
          if (!open && (id === 'folders' || id === 'sources') &&
            (types.includes('Files') || types.includes('application/x-filelane-asset-ids') || types.includes(FILE_BROWSER_DRAG_MIME))) nav.choose(id);
        }}>
        <button type="button" className="fl-vault-nav-toggle" aria-label={label}
          aria-expanded={open} aria-description={filtered ? '此分区有当前筛选条件' : undefined} aria-controls={control} onClick={() => nav.choose(open ? null : id)}>
          {open ? <ChevronDownIcon size={13} /> : <ChevronRightIcon size={13} />}
          <span>{label}</span>
          {count != null && <small title={`${count} 项`}>{count}</small>}
        </button>
        {open && actions}
      </div>
      <div id={control} hidden={!open} className="fl-vault-nav-panel">
        {open && <>{tools}<div className="fl-vault-nav-list" ref={scroll}
          onScroll={e => { position.current = e.currentTarget.scrollTop; }}>{children}</div></>}
      </div>
    </section>
  );
}
