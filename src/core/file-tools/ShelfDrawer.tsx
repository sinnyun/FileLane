import { ArchiveIcon, CopyIcon, ExternalLinkIcon, TrashIcon, XIcon } from '@shared/icons';
import { useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { IPC_COMMANDS } from '@shared/protocol';
import type { FrontendKernel } from '../kernel/kernel';
import { canDragToWindows, dragPaths } from './nativeDrag';
import {
  clearShelf,
  getShelfItems,
  isShelfOpen,
  removeFromShelf,
  setShelfOpen,
  subscribeShelf,
} from './shelf';

export function ShelfDrawer({ kernel, showFloatingTrigger = true }: { kernel: FrontendKernel; showFloatingTrigger?: boolean }) {
  const items = useSyncExternalStore(subscribeShelf, getShelfItems, getShelfItems);
  const open = useSyncExternalStore(subscribeShelf, isShelfOpen, isShelfOpen);

  // Browsing already has a shelf trigger in its toolbar; avoid covering bottom panel actions.
  if ((!open && (!showFloatingTrigger || items.length === 0)) || typeof document === 'undefined') return null;

  const canNative = canDragToWindows(kernel.bridge);

  const handleCopyAll = () => {
    const paths = items.map((it) => it.path);
    void kernel.bridge
      .invoke(IPC_COMMANDS.FS_CLIPBOARD_SET, { paths, mode: 'copy' })
      .then(() => {
        kernel.ui.pushToast(`已复制收集篮中 ${paths.length} 项`, 'success', 1400);
      })
      .catch(() => {
        void navigator.clipboard?.writeText(paths.join('\n'));
        kernel.ui.pushToast(`已复制 ${paths.length} 条路径`, 'info', 1400);
      });
  };

  const handleZipAll = () => {
    void kernel.bridge
      .invoke(IPC_COMMANDS.FS_TOOLS, { op: 'zip', paths: items.map((it) => it.path) })
      .then((res) => {
        if (res.changed) {
          kernel.ui.pushToast('已将收集篮压缩为 ZIP', 'success', 1600);
        }
      })
      .catch((err) => {
        kernel.ui.pushToast(err instanceof Error ? err.message : '压缩失败', 'error');
      });
  };

  return createPortal(
    <div
      style={{
        position: 'fixed',
        right: 16,
        ...(showFloatingTrigger ? { bottom: 36 } : { top: 84 }),
        zIndex: 950,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-end',
        gap: 6,
      }}
    >
      {open && (
        <section
          aria-label="临时文件收集篮"
          style={{
            width: 300,
            maxHeight: showFloatingTrigger ? 280 : 'min(280px, calc(100vh - 100px))',
            display: 'flex',
            flexDirection: 'column',
            borderRadius: 8,
            border: '1px solid var(--border, rgba(128,128,128,0.3))',
            background: 'var(--card, #1e1e24)',
            color: 'var(--foreground, #eee)',
            boxShadow: '0 8px 24px rgba(0,0,0,0.35)',
            padding: 8,
            gap: 6,
          }}
        >
          <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong style={{ fontSize: 12 }}>收集篮 · {items.length} 项</strong>
            <div style={{ display: 'flex', gap: 4 }}>
              {items.length > 0 && (
                <button type="button" className="fl-bw-btn" onClick={clearShelf}>
                  <TrashIcon size={14} aria-hidden="true" /> 清空
                </button>
              )}
              <button
                type="button"
                className="fl-bw-btn"
                aria-label="收起收集篮"
                onClick={() => setShelfOpen(false)}
              >
                <XIcon size={12} />
              </button>
            </div>
          </header>
          {items.length === 0 ? (
            <p style={{ margin: '6px 2px', fontSize: 12, opacity: 0.75, lineHeight: 1.5 }}>
              右键任意文件或预览面板点「加入收集篮」，即可跨浏览/项目/项目库暂存文件。
            </p>
          ) : (
            <>
              <div style={{ overflow: 'auto', flex: '1 1 auto', fontSize: 12 }}>
                {items.map((it) => (
                  <div
                    key={it.path}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '3px 4px',
                      borderBottom: '1px solid var(--border, rgba(128,128,128,0.12))',
                    }}
                  >
                    <span className="truncate" style={{ flex: '1 1 auto' }} title={it.path}>
                      {it.name}
                    </span>
                    <button
                      type="button"
                      className="fl-bw-tab-close"
                      aria-label={`移出 ${it.name}`}
                      onClick={() => removeFromShelf(it.path)}
                    >
                      <XIcon size={10} />
                    </button>
                  </div>
                ))}
              </div>
              <footer style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                <button type="button" className="fl-bw-btn" onClick={handleCopyAll}>
                  <CopyIcon size={14} aria-hidden="true" /> 复制全部
                </button>
                {kernel.bridge.isTauri?.() && (
                  <button type="button" className="fl-bw-btn" onClick={handleZipAll}>
                    <ArchiveIcon size={14} aria-hidden="true" /> 压缩为 ZIP
                  </button>
                )}
                {canNative && (
                  <button
                    type="button"
                    className="fl-bw-btn"
                    onPointerDown={() => dragPaths(kernel.ctx, items.map((it) => it.path))}
                  >
                    <ExternalLinkIcon size={14} aria-hidden="true" /> 拖出原文件
                  </button>
                )}
              </footer>
            </>
          )}
        </section>
      )}
      {showFloatingTrigger && items.length > 0 && (
        <button
          type="button"
          className="fl-bw-btn"
          aria-expanded={open}
          onClick={() => setShelfOpen(!open)}
          style={{
            borderRadius: 999,
            padding: '4px 12px',
            boxShadow: '0 4px 14px rgba(0,0,0,0.28)',
            border: '1px solid var(--border, rgba(128,128,128,0.35))',
            background: 'var(--card, #1e1e24)',
          }}
        >
          <ArchiveIcon size={14} aria-hidden="true" /> 收集篮 · {items.length}
        </button>
      )}
    </div>,
    document.body,
  );
}
