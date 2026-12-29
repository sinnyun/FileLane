import { MiddleEllipsis } from '@shared/MiddleEllipsis';
import { forwardRef, memo, useEffect, useId, useImperativeHandle, useRef, useState } from 'react';
import ArrowLeftIcon from 'kubai-icons-react/line/icons/arrow-left';
import ArrowRightIcon from 'kubai-icons-react/line/icons/arrow-right';
import ArrowUpIcon from 'kubai-icons-react/line/icons/arrow-up';
import ChevronDownIcon from 'kubai-icons-react/line/icons/chevron-down';
import ChevronRightIcon from 'kubai-icons-react/line/icons/chevron-right';
import RotateCwIcon from 'kubai-icons-react/line/icons/rotate-cw';
import type { BreadcrumbSegment, FileBrowserNavigationProps } from '../types';

export interface AddressBreadcrumbBarHandle {
  focusInput: () => void;
}

/**
 * Mature file explorer navigation & breadcrumb address bar:
 * - Back / Forward / Up / Refresh buttons
 * - Optional navigation history dropdown
 * - Clickable breadcrumbs with optional sibling subfolder dropdown on `›`
 * - Click-to-edit full path input (Ctrl+L / Alt+D)
 * - Copy current path button
 */
export const AddressBreadcrumbBar = memo(
  forwardRef<AddressBreadcrumbBarHandle, FileBrowserNavigationProps>(
    function AddressBreadcrumbBar(
      {
        currentPath,
        breadcrumbs,
        canGoBack,
        canGoForward,
        canGoUp,
        historyEntries,
        historyIndex,
        editable = true,
        placeholder = '输入路径后按回车…',
        onGoBack,
        onGoForward,
        onGoUp,
        onRefresh,
        onNavigate,
        onSelectHistoryIndex,
        completePath,
        onListSubfolders,
        onCopyPath,
        trailingSlot,
      },
      ref,
    ) {
      const [editing, setEditing] = useState(false);
      const [draft, setDraft] = useState('');
      const [historyOpen, setHistoryOpen] = useState(false);
      const [copied, setCopied] = useState(false);
      const [dropdownForPath, setDropdownForPath] = useState<string | null>(null);
      const [dropdownItems, setDropdownItems] = useState<BreadcrumbSegment[]>([]);
      const [dropdownLoading, setDropdownLoading] = useState(false);

      const listId = useId();
      const [completion,setCompletion] = useState<{query:string;paths:string[]}|null>(null);
      const suggestions=editing && completion?.query===draft ? completion.paths : [];
      useEffect(()=>{

        if(!editing || !completePath || !draft.trim())return;
        let live=true;
        const timer=setTimeout(()=>{void completePath(draft).then(paths=>{if(live)setCompletion({query:draft,paths})}).catch(()=>{});},180);
        return ()=>{live=false;clearTimeout(timer)};
      },[editing,draft,completePath]);
      const inputRef = useRef<HTMLInputElement | null>(null);
      const rootRef = useRef<HTMLDivElement | null>(null);

      const startEditing = () => {
        if (!editable) {
          return;
        }
        setHistoryOpen(false);
        setDropdownForPath(null);
        setDraft(currentPath);
        setEditing(true);
      };

      useImperativeHandle(ref, () => ({
        focusInput: startEditing,
      }));

      useEffect(() => {
        if (editing) {
          inputRef.current?.focus();
          inputRef.current?.select();
        }
      }, [editing]);

      useEffect(() => {
        if (!historyOpen && !dropdownForPath) {
          return;
        }
        const onDocMouseDown = (event: MouseEvent) => {
          if (!rootRef.current?.contains(event.target as Node)) {
            setHistoryOpen(false);
            setDropdownForPath(null);
          }
        };
        document.addEventListener('mousedown', onDocMouseDown);
        return () => document.removeEventListener('mousedown', onDocMouseDown);
      }, [historyOpen, dropdownForPath]);

      const commitDraft = () => {
        const trimmed = draft.trim();
        setEditing(false);
        if (trimmed && trimmed !== currentPath) {
          onNavigate(trimmed);
        }
      };

      const handleCopy = () => {
        if (!currentPath) {
          return;
        }
        if (onCopyPath) {
          onCopyPath(currentPath);
        } else {
          void navigator.clipboard?.writeText(currentPath);
        }
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1200);
      };

      const handleToggleSubfolders = async (segPath: string) => {
        if (!onListSubfolders) {
          return;
        }
        if (dropdownForPath === segPath) {
          setDropdownForPath(null);
          return;
        }
        setHistoryOpen(false);
        setDropdownForPath(segPath);
        setDropdownLoading(true);
        setDropdownItems([]);
        try {
          const list = await onListSubfolders(segPath);
          setDropdownItems(list);
        } catch {
          setDropdownItems([]);
        } finally {
          setDropdownLoading(false);
        }
      };

      const showHistoryBtn = Boolean(
        historyEntries && historyEntries.length > 1 && onSelectHistoryIndex,
      );

      return (
        <div className="fl-fb-address-bar" ref={rootRef} data-testid="fb-address-bar">
          <div className="fl-fb-nav-group">
            <button
              type="button"
              className="fl-fb-icon-btn"
              disabled={!canGoBack}
              onClick={onGoBack}
              title="返回上一页 (Alt+←)"
              aria-label="返回上一页"
            >
              <ArrowLeftIcon size={13} />
            </button>
            <button
              type="button"
              className="fl-fb-icon-btn"
              disabled={!canGoForward}
              onClick={onGoForward}
              title="前进到下一页 (Alt+→)"
              aria-label="前进"
            >
              <ArrowRightIcon size={13} />
            </button>
            {showHistoryBtn ? (
              <div className="fl-fb-popover-anchor">
                <button
                  type="button"
                  className="fl-fb-icon-btn fl-fb-icon-btn-narrow"
                  onClick={() => {
                    setDropdownForPath(null);
                    setHistoryOpen((v) => !v);
                  }}
                  title="浏览历史"
                  aria-label="浏览历史"
                  aria-expanded={historyOpen}
                >
                  <ChevronDownIcon size={11} />
                </button>
                {historyOpen ? (
                  <div className="fl-fb-popover" role="menu" aria-label="历史记录">
                    {historyEntries!.map((entry, idx) => {
                      const active = idx === historyIndex;
                      const label = entry || '根目录';
                      return (
                        <button
                          key={`${idx}-${entry}`}
                          type="button"
                          role="menuitem"
                          className={
                            active ? 'fl-fb-popover-item is-active' : 'fl-fb-popover-item'
                          }
                          title={label}
                          onClick={() => {
                            setHistoryOpen(false);
                            onSelectHistoryIndex!(idx);
                          }}
                        >
                          <span className="fl-fb-popover-dot">{active ? '●' : ''}</span>
                          <span className="fl-fb-popover-text">{label}</span>
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            ) : null}
            <button
              type="button"
              className="fl-fb-icon-btn"
              disabled={!canGoUp}
              onClick={onGoUp}
              title="返回上级文件夹 (Alt+↑ / Backspace)"
              aria-label="上级文件夹"
            >
              <ArrowUpIcon size={13} />
            </button>
            {onRefresh ? (
              <button
                type="button"
                className="fl-fb-icon-btn"
                onClick={onRefresh}
                title="刷新当前文件夹 (F5)"
                aria-label="刷新"
              >
                <RotateCwIcon size={12} />
              </button>
            ) : null}
          </div>

          <div
            className="fl-fb-crumb-box"
            onClick={() => {
              if (!editing && editable) {
                startEditing();
              }
            }}
            title={currentPath || placeholder}
          >
            {editing ? (
              <>
              <datalist id={listId}>{suggestions.map(p=><option key={p} value={p}/>)}</datalist>
              <input list={listId}
                ref={inputRef}
                type="text"
                className="fl-fb-addr-input"
                aria-label="地址栏路径"
                value={draft}
                placeholder={placeholder}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={commitDraft}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commitDraft();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    setEditing(false);
                  }
                }}
              />
              </>
            ) : breadcrumbs.length > 0 ? (
              <nav className="fl-fb-crumbs" aria-label="地址面包屑">
                {breadcrumbs.map((seg, index) => {
                  const isLast = index === breadcrumbs.length - 1;
                  const canExpand = Boolean(onListSubfolders) && !isLast;
                  return (
                    <span key={`${seg.path}-${index}`} className="fl-fb-crumb-item">
                      <button
                        type="button"
                        className={isLast ? 'fl-fb-crumb-btn is-current' : 'fl-fb-crumb-btn'}
                        onClick={(e) => {
                          e.stopPropagation();
                          setDropdownForPath(null);
                          onNavigate(seg.path);
                        }}
                      >
                        {seg.label}
                      </button>
                      {!isLast ? (
                        canExpand ? (
                          <span className="fl-fb-popover-anchor">
                            <button
                              type="button"
                              className="fl-fb-crumb-sep-btn"
                              aria-label={`展开 ${seg.label} 子文件夹`}
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleToggleSubfolders(seg.path);
                              }}
                            >
                              <ChevronRightIcon size={11} />
                            </button>
                            {dropdownForPath === seg.path ? (
                              <div
                                className="fl-fb-popover"
                                role="menu"
                                aria-label={`${seg.label} 子文件夹`}
                                onClick={(e) => e.stopPropagation()}
                              >
                                {dropdownLoading ? (
                                  <div className="fl-fb-popover-empty">加载中…</div>
                                ) : dropdownItems.length === 0 ? (
                                  <div className="fl-fb-popover-empty">无子文件夹</div>
                                ) : (
                                  dropdownItems.map((sub) => (
                                    <button
                                      key={sub.path}
                                      type="button"
                                      role="menuitem"
                                      className="fl-fb-popover-item"
                                      onClick={() => {
                                        setDropdownForPath(null);
                                        onNavigate(sub.path);
                                      }}
                                    >
                                      <MiddleEllipsis className="fl-fb-popover-text" text={sub.label} title={sub.path} style={{flex:"1 1 0"}}/>
                                    </button>
                                  ))
                                )}
                              </div>
                            ) : null}
                          </span>
                        ) : (
                          <span className="fl-fb-crumb-sep">
                            <ChevronRightIcon size={11} />
                          </span>
                        )
                      ) : null}
                    </span>
                  );
                })}
              </nav>
            ) : (
              <span className="fl-fb-addr-placeholder">{placeholder}</span>
            )}
          </div>

          {currentPath ? (
            <button
              type="button"
              className="fl-fb-icon-btn"
              onClick={handleCopy}
              title={copied ? '已复制路径' : '复制当前路径'}
              aria-label="复制路径"
            >
              {copied ? (
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M3 8.5l3 3 7-7" />
                </svg>
              ) : (
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="5" y="5" width="8" height="8" rx="1.5" />
                  <path d="M3 10.5V4a1 1 0 0 1 1-1h6.5" />
                </svg>
              )}
            </button>
          ) : null}

          {trailingSlot ? <div className="fl-fb-addr-trailing">{trailingSlot}</div> : null}
        </div>
      );
    },
  ),
);
