import {
  ArchiveIcon,
  ShieldIcon,
  LayersIcon,
  FolderOpenIcon,
  LayoutDashboardIcon,
  PuzzleIcon,
  CopyIcon,
  InfoIcon,
  MinusIcon,
  SquareIcon,
  SearchIcon,
  XIcon,
} from '@shared/icons';
import type { FrontendKernel } from '../kernel/kernel';
import { useEffect, useRef, useState, useSyncExternalStore, Fragment } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import './TitleBar.css';

import { IPC_COMMANDS } from '@shared/protocol';
import { workspaceLabels } from '../services/workspaceIds';
const workspaces = Object.values(workspaceLabels);
const workspaceIcons = { 浏览: FolderOpenIcon, 项目: LayoutDashboardIcon, 项目库: ArchiveIcon, 资产库: LayersIcon, 工作室: PuzzleIcon };
const appWindow = isTauri() ? getCurrentWindow() : null;

const SHORTCUT_GROUPS: ReadonlyArray<{ title: string; rows: ReadonlyArray<[string, string]> }> = [
  {
    title: '全局与工作空间',
    rows: [
      ['Ctrl + K', '打开全局搜索（文件名、通配符与系统索引）'],
      ['Ctrl + 1 / 2 / 3 / 4 / 5', '在「浏览 / 项目 / 项目库 / 资产库 / 工作室」之间切换'],
      ['Ctrl + /', '打开或关闭本快捷键速查'],
      ['Space', '调用系统 Quick Look 快速预览选中文件'],
      ['Alt + 拖拽', '将文件拖出到外部软件（保留原文件）'],
    ],
  },
  {
    title: '浏览工作空间',
    rows: [
      ['Tab', '双栏模式下切换当前活动窗格'],
      ['Ctrl + T / W', '新建标签页 / 关闭当前标签页'],
      ['Ctrl + L / Ctrl + F', '聚焦地址栏 / 搜索当前目录'],
      ['Alt + 左 / 右 / 上', '后退 / 前进 / 返回上一级'],
    ],
  },
  {
    title: '项目画布与项目库',
    rows: [
      ['滚轮缩放', '缩小自动切入「全景概览」，放大自动切入「精细看稿」'],
      ['Ctrl + Z / Ctrl + Shift + Z', '撤销 / 重做画布布局与连线'],
      ['Esc', '依次关闭弹窗、取消文件选择、返回上级'],
    ],
  },
];

const WORKFLOW_NOTES: ReadonlyArray<[string, string]> = [
  ['只读挂载', '不占磁盘空间，适合快速查阅已归档项目'],
  ['检出编辑', '将归档文件释放到工作区继续修改'],
];

type Workspace = (typeof workspaces)[number];
export function TitleBar({
  kernel,
  active,
  searchHostRef,
  onChange,
}: {
  kernel?: FrontendKernel;
  active?: Workspace;
  searchHostRef?: (node: HTMLDivElement | null) => void;
  onChange?: (name: Workspace) => void;
}) {
  const actions = useSyncExternalStore(
    (cb) => kernel?.ui.subscribe(cb) ?? (() => {}),
    () => kernel?.ui.getSnapshot().titleActions,
  );
  const globalSearchAvailable = useSyncExternalStore(
    (cb) => kernel?.ui.subscribe(cb) ?? (() => {}),
    () =>
      Boolean(
        kernel?.ui.getSnapshot().commands.some((command) => command.id === 'photowall-search'),
      ),
  );
  const [selected, setSelected] = useState<(typeof workspaces)[number]>('浏览');
  const [maximized, setMaximized] = useState(false);
  const [elevated, setElevated] = useState(false);
  useEffect(() => {
    let live = true;
    if (kernel?.bridge.isTauri()) {
      void kernel.bridge.invoke(IPC_COMMANDS.HOST_GET_ADMIN_MODE, {}).then(status => {
        if (live) setElevated(status.currentElevated);
      }).catch(() => { /* An unknown token is not evidence of elevation. */ });
    }
    return () => { live = false; };
  }, [kernel]);
  const dropAdvice = '当前 FileLane 以管理员身份运行，Windows 会阻止普通资源管理器向更高权限窗口拖入。浏览中可复制后粘贴，资产库可点「导入素材」。要恢复拖入，请关闭「设置 → 程序 → 以管理员身份运行程序」，退出后从普通入口重新打开。';
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const shortcutsModalRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!kernel) return;
    const offToggle = kernel.ui.registerCommand({
      id: 'shell.toggle-shortcuts',
      label: '打开或关闭快捷键速查',
      matches: (e) => (e.ctrlKey || e.metaKey) && !e.altKey && e.key === '/',
      execute: () => setShortcutsOpen((prev) => !prev),
    });
    const offEsc = kernel.ui.registerCommand({
      id: 'shell.close-shortcuts-esc',
      label: '按 Esc 关闭快捷键速查',
      matches: (e) => e.key === 'Escape' && shortcutsOpen,
      execute: () => setShortcutsOpen(false),
    });
    return () => {
      offToggle();
      offEsc();
    };
  }, [kernel, shortcutsOpen]);

  useEffect(() => {
    if (shortcutsOpen) {
      shortcutsModalRef.current?.focus();
    }
  }, [shortcutsOpen]);

  useEffect(() => {
    if (!appWindow) return;
    const refresh = () => void appWindow.isMaximized().then(setMaximized);
    refresh();
    window.addEventListener('resize', refresh);
    return () => window.removeEventListener('resize', refresh);
  }, []);

  const sizeLabel = maximized ? '还原' : '最大化';
  return (
    <>
      <header
        className="fl-titlebar"
        data-tauri-drag-region
        onKeyDown={(event) => {
          if (
            (event.ctrlKey || event.metaKey) &&
            !event.altKey &&
            !event.shiftKey &&
            event.key.toLowerCase() === 'f'
          ) {
            const input = event.currentTarget.querySelector<HTMLInputElement>(
              '.fl-titlebar-search-slot input[type="search"]',
            );
            if (input) {
              event.preventDefault();
              input.focus();
              input.select();
            }
          }
        }}
      >
        <div className="fl-brand" data-tauri-drag-region>
          <strong data-tauri-drag-region>FileLane</strong>
          {actions?.map((action) => (
            <Fragment key={action.id}>{action.render()}</Fragment>
          ))}
          <button
            type="button"
            title="快捷键与工作流说明 (Ctrl+/)"
            aria-label="快捷键与工作流说明"
            aria-expanded={shortcutsOpen}
            onClick={() => setShortcutsOpen((prev) => !prev)}
          >
            <InfoIcon size={14} />
          </button>
        </div>
        <div className="fl-workspace-switch" role="group" aria-label="工作空间">
          {workspaces.map((name) => {
            const Icon = workspaceIcons[name];
            return (
              <button
                key={name}
                data-drop-archive={name === workspaceLabels.archive ? '' : undefined}
                aria-label={name}
                title={name}
                type="button"
                aria-pressed={(active ?? selected) === name}
                onClick={() => {
                  setSelected(name);
                  onChange?.(name);
                }}
              >
                <Icon size={17} />
                <span>{name}</span>
              </button>
            );
          })}
        </div>
        <div className="fl-titlebar-end" data-tauri-drag-region>
          {elevated && <button type="button" className="fl-titlebar-drop-note" title={dropAdvice}
            aria-label="管理员权限：查看文件拖入限制" onClick={() => kernel?.ui.pushToast(dropAdvice, 'warning', 10000)}>
            <ShieldIcon size={14} aria-hidden="true" />管理员
          </button>}
          <div className="fl-titlebar-search-box">
            <div className="fl-titlebar-search-slot" ref={searchHostRef} />
            <button
              type="button"
              className="fl-titlebar-global-search"
              aria-label="全局搜索"
              title={globalSearchAvailable ? '全局搜索 (Ctrl+K / Alt+Space)' : '全局搜索插件未启用'}
              disabled={!globalSearchAvailable}
              onClick={() => kernel?.ui.executeCommand('photowall-search')}
            >
              <SearchIcon size={15} />
              <span className="fl-titlebar-global-label">全局搜索</span>
              <span className="fl-titlebar-global-short" aria-hidden="true">
                全局
              </span>
              <kbd aria-hidden="true">Ctrl+K</kbd>
            </button>
          </div>
          {appWindow && (
            <div className="fl-window-controls">
              <button
                type="button"
                title="最小化"
                aria-label="最小化"
                onClick={() => void appWindow.minimize()}
              >
                <MinusIcon size={12} />
              </button>
              <button
                type="button"
                title={sizeLabel}
                aria-label={sizeLabel}
                onClick={() => void appWindow.toggleMaximize()}
              >
                {maximized ? <CopyIcon size={12} /> : <SquareIcon size={12} />}
              </button>
              <button
                type="button"
                title="关闭"
                aria-label="关闭"
                onClick={() => void appWindow.close()}
              >
                <XIcon size={12} />
              </button>
            </div>
          )}
        </div>
      </header>
      {shortcutsOpen && (
        <div
          className="fl-modal-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setShortcutsOpen(false);
          }}
        >
          <div
            ref={shortcutsModalRef}
            className="fl-modal fl-shortcuts-modal"
            role="dialog"
            aria-modal="true"
            aria-label="快捷键与工作流说明"
            tabIndex={-1}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                setShortcutsOpen(false);
              }
            }}
          >
            <div className="fl-modal-header">
              <h3 className="fl-modal-title">快捷键与工作流速查</h3>
              <button
                type="button"
                className="fl-btn"
                aria-label="关闭快捷键速查"
                onClick={() => setShortcutsOpen(false)}
              >
                <XIcon size={14} />
              </button>
            </div>
            <div className="fl-modal-body">
              {SHORTCUT_GROUPS.map((group) => (
                <section key={group.title} className="fl-shortcut-section">
                  <h4 className="fl-section-heading">{group.title}</h4>
                  <dl className="fl-shortcut-list">
                    {group.rows.map(([keys, desc]) => (
                      <div key={keys} className="fl-shortcut-row">
                        <dt>
                          <kbd>{keys}</kbd>
                        </dt>
                        <dd>{desc}</dd>
                      </div>
                    ))}
                  </dl>
                </section>
              ))}
              <section className="fl-shortcut-section">
                <h4 className="fl-section-heading">归档工作流说明</h4>
                <dl className="fl-shortcut-list">
                  {WORKFLOW_NOTES.map(([term, desc]) => (
                    <div key={term} className="fl-shortcut-row">
                      <dt className="fl-shortcut-term">{term}</dt>
                      <dd>{desc}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
