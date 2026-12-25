import { useEffect, useState } from 'react';
import { API_DISPLAY_URL } from '../api/client';
import type { FsEntry } from '../api/types';
import { CloseIcon } from '../components/icons';
import type { BackendStatus } from '../hooks/useBackendStatus';
import { formatArchName, formatClockTime, formatOsName, formatUptime } from '../lib/format';

export type ModalState =
  | { kind: 'mkdir'; parentPath: string }
  | { kind: 'rename'; entry: FsEntry }
  | { kind: 'move'; entry: FsEntry; suggestedDirs: { name: string; path: string }[] }
  | { kind: 'delete'; entry: FsEntry }
  | { kind: 'system' };

interface ActionModalsProps {
  modal: ModalState;
  backend: BackendStatus;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onConfirmMkdir: (parentPath: string, name: string) => void;
  onConfirmRename: (entry: FsEntry, newName: string) => void;
  onConfirmMove: (entry: FsEntry, targetDir: string) => void;
  onConfirmDelete: (entry: FsEntry, recursive: boolean) => void;
}

export function ActionModals({
  modal,
  backend,
  busy,
  error,
  onClose,
  onConfirmMkdir,
  onConfirmRename,
  onConfirmMove,
  onConfirmDelete,
}: ActionModalsProps) {
  const [textValue, setTextValue] = useState(() => {
    if (modal.kind === 'rename') return modal.entry.name;
    if (modal.kind === 'move') return modal.suggestedDirs[0]?.path ?? '';
    return '';
  });

  useEffect(() => {
    function handleEsc(event: KeyboardEvent) {
      if (event.key === 'Escape' && !busy) {
        onClose();
      }
    }
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [busy, onClose]);

  return (
    <div
      className="fl-modal-backdrop"
      role="dialog"
      aria-modal="true"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) {
          onClose();
        }
      }}
    >
      <div className="fl-modal">
        <div className="fl-modal__head">
          <h2 className="fl-modal__title">
            {modal.kind === 'mkdir' && '新建文件夹'}
            {modal.kind === 'rename' && '重命名项目'}
            {modal.kind === 'move' && '移动到文件夹'}
            {modal.kind === 'delete' && '确认删除'}
            {modal.kind === 'system' && '运行环境与后端状态'}
          </h2>
          <button
            type="button"
            className="fl-mini-btn"
            onClick={onClose}
            disabled={busy}
            aria-label="关闭弹窗"
          >
            <CloseIcon size={15} />
          </button>
        </div>

        {modal.kind === 'mkdir' && (
          <form
            className="fl-modal__body"
            onSubmit={(event) => {
              event.preventDefault();
              if (textValue.trim()) {
                onConfirmMkdir(modal.parentPath, textValue.trim());
              }
            }}
          >
            <p className="fl-modal__desc">
              位置：<code>{modal.parentPath}</code>
            </p>
            <label className="fl-modal__label" htmlFor="fl-mkdir-input">
              文件夹名称
            </label>
            <input
              id="fl-mkdir-input"
              className="fl-modal__input"
              value={textValue}
              onChange={(event) => setTextValue(event.target.value)}
              placeholder="例如：assets 或 2026-notes"
              autoFocus
              disabled={busy}
            />
            {error && (
              <p className="fl-modal__error" role="alert">
                {error}
              </p>
            )}
            <div className="fl-modal__footer">
              <button type="button" className="button button--ghost button--small" onClick={onClose} disabled={busy}>
                取消
              </button>
              <button
                type="submit"
                className="button button--primary button--small"
                disabled={busy || !textValue.trim()}
              >
                {busy ? '创建中…' : '创建'}
              </button>
            </div>
          </form>
        )}

        {modal.kind === 'rename' && (
          <form
            className="fl-modal__body"
            onSubmit={(event) => {
              event.preventDefault();
              if (textValue.trim()) {
                onConfirmRename(modal.entry, textValue.trim());
              }
            }}
          >
            <p className="fl-modal__desc">
              原名称：<code>{modal.entry.name}</code>
            </p>
            <label className="fl-modal__label" htmlFor="fl-rename-input">
              新名称
            </label>
            <input
              id="fl-rename-input"
              className="fl-modal__input"
              value={textValue}
              onChange={(event) => setTextValue(event.target.value)}
              autoFocus
              disabled={busy}
            />
            {error && (
              <p className="fl-modal__error" role="alert">
                {error}
              </p>
            )}
            <div className="fl-modal__footer">
              <button type="button" className="button button--ghost button--small" onClick={onClose} disabled={busy}>
                取消
              </button>
              <button
                type="submit"
                className="button button--primary button--small"
                disabled={busy || !textValue.trim()}
              >
                {busy ? '重命名中…' : '确认'}
              </button>
            </div>
          </form>
        )}

        {modal.kind === 'move' && (
          <form
            className="fl-modal__body"
            onSubmit={(event) => {
              event.preventDefault();
              if (textValue.trim()) {
                onConfirmMove(modal.entry, textValue.trim());
              }
            }}
          >
            <p className="fl-modal__desc">
              移动项目：<code>{modal.entry.name}</code>
            </p>
            <label className="fl-modal__label" htmlFor="fl-move-input">
              目标文件夹路径
            </label>
            <input
              id="fl-move-input"
              className="fl-modal__input"
              value={textValue}
              onChange={(event) => setTextValue(event.target.value)}
              placeholder="输入目标文件夹绝对路径"
              autoFocus
              disabled={busy}
            />
            {modal.suggestedDirs.length > 0 && (
              <div className="fl-modal__chips">
                {modal.suggestedDirs.map((dir) => (
                  <button
                    key={dir.path}
                    type="button"
                    className={`fl-chip${textValue === dir.path ? ' is-selected' : ''}`}
                    onClick={() => setTextValue(dir.path)}
                    title={dir.path}
                  >
                    {dir.name}
                  </button>
                ))}
              </div>
            )}
            {error && (
              <p className="fl-modal__error" role="alert">
                {error}
              </p>
            )}
            <div className="fl-modal__footer">
              <button type="button" className="button button--ghost button--small" onClick={onClose} disabled={busy}>
                取消
              </button>
              <button
                type="submit"
                className="button button--primary button--small"
                disabled={busy || !textValue.trim()}
              >
                {busy ? '移动中…' : '移动'}
              </button>
            </div>
          </form>
        )}

        {modal.kind === 'delete' && (
          <div className="fl-modal__body">
            <p className="fl-modal__desc">
              确定要永久删除{modal.entry.kind === 'dir' ? '文件夹' : '文件'}{' '}
              <code>{modal.entry.name}</code> 吗？此操作不会经过回收站。
            </p>
            <p className="fl-modal__path-note">{modal.entry.path}</p>
            {error && (
              <p className="fl-modal__error" role="alert">
                {error}
              </p>
            )}
            <div className="fl-modal__footer">
              <button type="button" className="button button--ghost button--small" onClick={onClose} disabled={busy}>
                取消
              </button>
              <button
                type="button"
                className="button button--danger button--small"
                onClick={() => onConfirmDelete(modal.entry, modal.entry.kind === 'dir')}
                disabled={busy}
              >
                {busy ? '删除中…' : '永久删除'}
              </button>
            </div>
          </div>
        )}

        {modal.kind === 'system' && (
          <div className="fl-modal__body">
            <dl className="fl-sys-grid">
              <div>
                <dt>连接状态</dt>
                <dd>
                  {backend.status === 'online'
                    ? `在线 · ${backend.latencyMs ?? 0} ms`
                    : backend.status === 'checking'
                      ? '检测中'
                      : '离线'}
                </dd>
              </div>
              <div>
                <dt>API 地址</dt>
                <dd>
                  <code>{API_DISPLAY_URL}</code>
                </dd>
              </div>
              <div>
                <dt>后端版本</dt>
                <dd>{backend.health ? `v${backend.health.version} (${backend.health.apiVersion})` : '—'}</dd>
              </div>
              <div>
                <dt>Tauri 运行时</dt>
                <dd>{backend.system ? `v${backend.system.tauriVersion}` : '—'}</dd>
              </div>
              <div>
                <dt>操作系统</dt>
                <dd>
                  {backend.system
                    ? `${formatOsName(backend.system.os)} · ${formatArchName(backend.system.arch)}`
                    : '—'}
                </dd>
              </div>
              <div>
                <dt>运行时长</dt>
                <dd>{backend.health ? formatUptime(backend.health.uptimeSeconds) : '—'}</dd>
              </div>
              <div>
                <dt>进程 PID</dt>
                <dd>{backend.system?.pid ?? '—'}</dd>
              </div>
              <div>
                <dt>最近检测</dt>
                <dd>{formatClockTime(backend.lastCheckedAt)}</dd>
              </div>
            </dl>
            <div className="fl-modal__footer">
              <button
                type="button"
                className="button button--ghost button--small"
                onClick={() => void backend.refresh()}
                disabled={backend.isRefreshing}
              >
                重新检测
              </button>
              <button type="button" className="button button--primary button--small" onClick={onClose}>
                完成
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
