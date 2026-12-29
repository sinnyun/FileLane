import {
  CheckIcon,
  LayersIcon,
  SettingsIcon,
  UndoIcon,
  XIcon,
} from '@shared/icons';
import { useState, useSyncExternalStore } from 'react';
import { FloatingPanel } from '@core/floating-panel';
import type { Context } from 'cordis';
import { useFieldValue } from '../logic/useFieldValue';
import type { SettingsProps } from '../types';
import type { SettingField } from '@core/services/ui.service';
import '../settings.css';

function Fields({ fields }: { fields: readonly SettingField[] }) {
  return fields.map((f) => <Field key={f.label} f={f} />);
}

function Field({ f }: { f: SettingField }) {
  useFieldValue(f);
  return (
    <label className="fl-setting" key={f.label}>
      <span className="fl-settings-field-label">{f.type === 'toggle' ? <CheckIcon size={14} aria-hidden="true" /> : f.type === 'select' ? <LayersIcon size={14} aria-hidden="true" /> : <SettingsIcon size={14} aria-hidden="true" />} {f.label}</span>
      {f.type === 'toggle' ? (
        <input type="checkbox" checked={f.value} onChange={(e) => f.change(e.target.checked)} />
      ) : f.type === 'select' ? (
        <select value={f.value} onChange={(e) => f.change(e.target.value)}>
          {f.options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </select>
      ) : (
        <span>
          {f.value} px{' '}
          <input
            type="range"
            min={f.min}
            max={f.max}
            value={f.value}
            onChange={(e) => f.change(e.target.valueAsNumber)}
          />
        </span>
      )}
    </label>
  );
}

function Settings({ ctx, close }: SettingsProps) {
  const sections = useSyncExternalStore(
    (cb) => ctx.ui.subscribe(cb),
    () => ctx.ui.getSnapshot().settings,
  );
  const [id, select] = useState('');
  const [query, setQuery] = useState('');
  const [resetId, confirmReset] = useState('');
  const term = query.trim().toLowerCase();
  const matches = (text: string) => text.toLowerCase().includes(term);
  const results = sections.flatMap((s) => {
    if (matches(s.title) || s.keywords?.some(matches)) return [s];
    const fields = s.fields?.filter(
      (f) => matches(f.label) || (f.type === 'select' && f.options.some((o) => matches(o.label))),
    );
    return fields?.length ? [{ ...s, fields }] : [];
  });
  const section = results.find((s) => s.id === id) ?? results[0];
  return (
    <FloatingPanel
      ctx={ctx} panelId="settings" mode="native-modal" scope="window"
      ariaLabel="设置" className="fl-settings" initialSize={{width:780,height:650}}
      minSize={{width:400,height:280}} onClose={close} closeAriaLabel="关闭设置"
      header={<>
        <span className="fl-settings-head-label"><SettingsIcon size={14} aria-hidden="true" /> 设置</span>
        <input
          type="search"
          aria-label="搜索设置"
          placeholder="搜索设置或选项"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            confirmReset('');
          }}
        />
      </>}
    >
        <div className="fl-settings-body">
          <nav>
            {results.map((s) => (
              <button
                key={s.id}
                aria-current={s === section}
                onClick={() => {
                  select(s.id);
                  confirmReset('');
                }}
              >
                <span aria-hidden="true">{s.icon ? <s.icon size={16} /> : <SettingsIcon size={16} />}</span> {s.title}
              </button>
            ))}
          </nav>
          <section key={section?.id}>
            <h2><span aria-hidden="true">{section?.icon ? <section.icon size={16} /> : <SettingsIcon size={16} />}</span> {section?.title ?? (term ? '未找到匹配的设置' : '暂无可用设置')}</h2>
            {!section && term && (
              <button className="fl-setting-action" onClick={() => setQuery('')}>
                <XIcon size={14} aria-hidden="true" /> 清除搜索
              </button>
            )}
            {section?.description && <p className="fl-settings-note">{section.description}</p>}
            {section?.fields && <Fields fields={section.fields} />}
            {section?.component && <section.component ctx={ctx} />}
            {section?.reset && !term && (
              <div className="fl-settings-reset">
                {resetId === section.id ? (
                  <>
                    <span>恢复「{section.title}」的默认设置？</span>
                    <button className="fl-setting-action" onClick={() => confirmReset('')}>
                      <XIcon size={14} aria-hidden="true" /> 取消
                    </button>
                    <button
                      className="fl-setting-action"
                      onClick={() => {
                        section.reset?.();
                        confirmReset('');
                      }}
                    >
                      <CheckIcon size={14} aria-hidden="true" /> 确认恢复
                    </button>
                  </>
                ) : (
                  <button className="fl-setting-action" onClick={() => confirmReset(section.id)}>
                    <UndoIcon size={14} aria-hidden="true" /> 恢复本页默认值
                  </button>
                )}
              </div>
            )}
          </section>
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
