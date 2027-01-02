import {
  CheckIcon,
  DownloadIcon,
  FolderOpenIcon,
  HardDriveIcon,
  ImageIcon,
  LayoutDashboardIcon,
  LayersIcon,
  PuzzleIcon,
  SearchIcon,
  SettingsIcon,
  UndoIcon,
  XIcon,
} from '@shared/icons';
import { useState, useSyncExternalStore } from 'react';
import { FloatingPanel } from '@core/floating-panel';
import type { Context } from 'cordis';
import { useFieldValue } from '../logic/useFieldValue';
import type { SettingsProps } from '../types';
import type { SettingField, SettingsSection, UiIcon } from '@core/services/ui.service';
import '../settings.css';

type PageId = 'interface' | 'browse' | 'project' | 'apps' | 'extensions' | 'system';

interface SettingsPageDef {
  id: PageId;
  label: string;
  icon: UiIcon;
  description: string;
  sectionIds: readonly string[];
}

const PAGE_DEFS: readonly SettingsPageDef[] = [
  {
    id: 'interface',
    label: '界面与启动',
    icon: ImageIcon,
    description: '外观主题、图标风格与程序启动方式。',
    sectionIds: ['ui-theme', 'program-privilege'],
  },
  {
    id: 'browse',
    label: '文件与浏览',
    icon: FolderOpenIcon,
    description: '浏览布局、标签页、文件操作、工具栏、快捷键、预览与搜索索引。',
    sectionIds: [
      'browser',
      'browser-tabs',
      'file-actions',
      'file-keys',
      'file-bar',
      'file-menu',
      'file-preview',
      'file-search',
    ],
  },
  {
    id: 'project',
    label: '项目与画布',
    icon: LayoutDashboardIcon,
    description: '项目布局、画布交互预设与项目库显示偏好。',
    sectionIds: ['project-layout', 'workspace-reactflow', 'workspace-library'],
  },
  {
    id: 'apps',
    label: '应用与更新',
    icon: DownloadIcon,
    description: '外部软件安装、更新检查与内置工具托管。',
    sectionIds: ['app-manager', 'ui-updater'],
  },
  {
    id: 'extensions',
    label: '插件管理',
    icon: PuzzleIcon,
    description: '统一管理内置插件、独立扩展与扩展仓库。',
    sectionIds: ['plugins', 'feature-extension-host'],
  },
  {
    id: 'system',
    label: '系统与维护',
    icon: HardDriveIcon,
    description: '性能缓存、诊断与设置备份。',
    sectionIds: ['file-performance', 'diagnostics', 'backup'],
  },
];

function pageIdForSection(section: SettingsSection): PageId {
  const known = PAGE_DEFS.find((page) => page.sectionIds.includes(section.id));
  return known?.id ?? 'system';
}

function Fields({ fields }: { fields: readonly SettingField[] }) {
  return (
    <div className="fl-settings-fields">
      {fields.map((field) => (
        <Field key={field.label} field={field} />
      ))}
    </div>
  );
}

function Field({ field }: { field: SettingField }) {
  useFieldValue(field);
  const icon =
    field.type === 'select' ? (
      <LayersIcon size={14} aria-hidden="true" />
    ) : field.type === 'range' ? (
      <SettingsIcon size={14} aria-hidden="true" />
    ) : null;
  return (
    <label className={`fl-setting is-${field.type}`}>
      <span className="fl-settings-field-label">
        {icon}
        {field.label}
      </span>
      {field.type === 'toggle' ? (
        <input
          type="checkbox"
          checked={field.value}
          onChange={(event) => field.change(event.target.checked)}
        />
      ) : field.type === 'select' ? (
        <select value={field.value} onChange={(event) => field.change(event.target.value)}>
          {field.options.map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </select>
      ) : (
        <span className="fl-setting-range">
          <span className="fl-setting-value">{field.value} px</span>
          <input
            type="range"
            min={field.min}
            max={field.max}
            value={field.value}
            onChange={(event) => {
              const next = event.target.valueAsNumber;
              field.change(Number.isFinite(next) ? next : Number(event.target.value));
            }}
          />
        </span>
      )}
    </label>
  );
}

interface SectionCardProps {
  ctx: Context;
  section: SettingsSection;
  filtered: boolean;
  resetOpen: boolean;
  onAskReset: (id: string) => void;
  onCancelReset: () => void;
  onConfirmReset: (id: string) => void;
}

function SectionCard({
  ctx,
  section,
  filtered,
  resetOpen,
  onAskReset,
  onCancelReset,
  onConfirmReset,
}: SectionCardProps) {
  const Icon = section.icon ?? SettingsIcon;
  const headingId = `fl-settings-heading-${section.id}`;
  const Content = section.component;
  return (
    <article
      className="fl-settings-card"
      data-section-id={section.id}
      aria-labelledby={headingId}
    >
      <header className="fl-settings-card-head">
        <span className="fl-settings-card-icon" aria-hidden="true">
          <Icon size={16} />
        </span>
        <div className="fl-settings-card-heading">
          <h2 id={headingId}>{section.title}</h2>
          {section.description && <p className="fl-settings-note">{section.description}</p>}
        </div>
      </header>
      <div className="fl-settings-card-body">
        {section.fields && section.fields.length > 0 && <Fields fields={section.fields} />}
        {Content && <Content ctx={ctx} />}
      </div>
      {section.reset && !filtered && (
        <footer className="fl-settings-card-foot">
          {resetOpen ? (
            <div className="fl-settings-confirm" role="group" aria-label={`确认恢复 ${section.title}`}>
              <span>恢复「{section.title}」的默认设置？</span>
              <button type="button" className="fl-setting-action" onClick={onCancelReset}>
                <XIcon size={14} aria-hidden="true" /> 取消
              </button>
              <button
                type="button"
                className="fl-setting-action is-primary"
                onClick={() => onConfirmReset(section.id)}
              >
                <CheckIcon size={14} aria-hidden="true" /> 确认恢复
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="fl-setting-action"
              onClick={() => onAskReset(section.id)}
            >
              <UndoIcon size={14} aria-hidden="true" /> 恢复默认值
            </button>
          )}
        </footer>
      )}
    </article>
  );
}

function Settings({ ctx, close }: SettingsProps) {
  const registeredSections = useSyncExternalStore(
    (cb) => ctx.ui.subscribe(cb),
    () => ctx.ui.getSnapshot().settings,
  );
  // The extension host's existing component is embedded by the permanent
  // plugin-management section; it is not a separate user-facing settings card.
  const hasUnifiedManager = registeredSections.some(section => section.id === 'plugins');
  const sections = registeredSections.filter(section => !hasUnifiedManager || section.id !== 'feature-extension-host');
  const [pageId, setPageId] = useState<PageId>('interface');
  const [query, setQuery] = useState('');
  const [resetId, confirmReset] = useState('');
  const term = query.trim().toLowerCase();
  const matches = (text: string) => text.toLowerCase().includes(term);
  const searching = term.length > 0;
  const results = sections.flatMap((section) => {
    if (matches(section.title) || section.keywords?.some(matches)) return [section];
    const fields = section.fields?.filter(
      (field) =>
        matches(field.label) ||
        (field.type === 'select' && field.options.some((option) => matches(option.label))),
    );
    return fields?.length ? [{ ...section, fields }] : [];
  });

  const pages = PAGE_DEFS.map((def) => ({
    ...def,
    sections: sections.filter((section) => pageIdForSection(section) === def.id),
  })).filter((page) => page.sections.length > 0);
  const currentPage = pages.find((page) => page.id === pageId) ?? pages[0];
  const resetSection = (id: string) => {
    const target = sections.find((section) => section.id === id);
    target?.reset?.();
    confirmReset('');
  };

  return (
    <FloatingPanel
      ctx={ctx}
      panelId="settings"
      mode="native-modal"
      scope="window"
      ariaLabel="设置"
      className="fl-settings"
      initialSize={{ width: 860, height: 690 }}
      minSize={{ width: 420, height: 320 }}
      onClose={close}
      closeAriaLabel="关闭设置"
      header={
        <>
          <span className="fl-settings-head-label">
            <SettingsIcon size={15} aria-hidden="true" /> 设置
          </span>
          <label className="fl-settings-search">
            <SearchIcon size={14} aria-hidden="true" />
            <input
              type="search"
              aria-label="搜索设置"
              placeholder="搜索设置或选项"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                confirmReset('');
              }}
            />
          </label>
        </>
      }
    >
      <div className="fl-settings-body">
        <nav className="fl-settings-pages" role="tablist" aria-label="设置分页">
          {pages.map((page) => {
            const PageIcon = page.icon;
            const active = !searching && page === currentPage;
            return (
              <button
                key={page.id}
                type="button"
                role="tab"
                aria-selected={active}
                aria-label={page.label}
                className={active ? 'is-active' : undefined}
                onClick={() => {
                  setPageId(page.id);
                  setQuery('');
                  confirmReset('');
                }}
              >
                <span className="fl-settings-page-icon" aria-hidden="true">
                  <PageIcon size={16} />
                </span>
                <span className="fl-settings-page-label">{page.label}</span>
                <span className="fl-settings-page-count" aria-hidden="true">
                  {page.sections.length}
                </span>
              </button>
            );
          })}
        </nav>

        <div className="fl-settings-content">
          {searching ? (
            <>
              <div className="fl-settings-content-head">
                <div>
                  <h2>搜索结果</h2>
                  <p className="fl-settings-note">
                    {results.length > 0
                      ? `在所有分页中找到 ${results.length} 组匹配设置`
                      : '没有找到匹配的设置或选项'}
                  </p>
                </div>
                <button type="button" className="fl-setting-action" onClick={() => setQuery('')}>
                  <XIcon size={14} aria-hidden="true" /> 清除搜索
                </button>
              </div>
              {results.length === 0 ? (
                <div className="fl-settings-empty">
                  <span className="fl-settings-empty-icon" aria-hidden="true">
                    <SearchIcon size={22} />
                  </span>
                  <strong>未找到匹配的设置</strong>
                  <p className="fl-settings-note">尝试更换关键词，或清除搜索后按分页浏览全部设置。</p>
                </div>
              ) : (
                <div className="fl-settings-cards">
                  {results.map((section) => (
                    <SectionCard
                      key={section.id}
                      ctx={ctx}
                      section={section}
                      filtered
                      resetOpen={false}
                      onAskReset={confirmReset}
                      onCancelReset={() => confirmReset('')}
                      onConfirmReset={resetSection}
                    />
                  ))}
                </div>
              )}
            </>
          ) : currentPage ? (
            <>
              <div className="fl-settings-content-head">
                <div>
                  <h2>{currentPage.label}</h2>
                  <p className="fl-settings-note">{currentPage.description}</p>
                </div>
                <span className="fl-settings-section-count">
                  {currentPage.sections.length} 个设置分组
                </span>
              </div>
              <div
                className="fl-settings-cards"
                role="tabpanel"
                aria-label={currentPage.label}
              >
                {currentPage.sections.map((section) => (
                  <SectionCard
                    key={section.id}
                    ctx={ctx}
                    section={section}
                    filtered={false}
                    resetOpen={resetId === section.id}
                    onAskReset={confirmReset}
                    onCancelReset={() => confirmReset('')}
                    onConfirmReset={resetSection}
                  />
                ))}
              </div>
            </>
          ) : (
            <div className="fl-settings-empty">
              <span className="fl-settings-empty-icon" aria-hidden="true">
                <SettingsIcon size={22} />
              </span>
              <strong>暂无可用设置</strong>
              <p className="fl-settings-note">启用相关插件后，其设置分组会显示在这里。</p>
            </div>
          )}
        </div>
      </div>
    </FloatingPanel>
  );
}

export function SettingsButton({ ctx }: { ctx: Context }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        title="设置"
        aria-label="设置"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <SettingsIcon size={16} />
      </button>
      {open && <Settings ctx={ctx} close={() => setOpen(false)} />}
    </>
  );
}
