import { createContext, useContext, useState } from 'react';
import { SearchIcon, XIcon } from './icons';
import './PluginFilters.css';

type Options = Record<string, string>;
export interface SearchItem {
  terms: (string | null | undefined)[];
  groups: string[];
  states: string[];
}

/** This is view state only, not an installation or capability registry. */
export type PluginManagementSource = 'all' | 'builtin' | 'installed' | 'repository';
export interface PluginManagementFilter {
  source: PluginManagementSource;
  query: string;
  group: string;
  state: string;
  setSource: (source: PluginManagementSource) => void;
  /** False only when current authoritative host state blocks package operations. */
  canManagePackages?: boolean;
}
export const PluginManagementContext = createContext<PluginManagementFilter | null>(null);

export const PLUGIN_FUNCTIONS: Options = {
  workspace: '工作空间', canvas: '项目画布与关系', files: '文件浏览与索引',
  library: '项目库与资产', studio: '工作室与生产',
  thumbnail: '缩略图', preview: '文件预览', tool: '文件工具',
  inspector: '属性检查器', background: '后台与任务', template_scan: '模板槽位扫描', system: '界面与系统',
  other: '其他功能', unknown: '未声明',
};
export const PLUGIN_STATES: Options = {
  active: '已激活', disabled: '已关闭', inactive: '已开启但未运行', waiting: '等待服务',
  error: '异常', update: '可更新', available: '可安装', current: '已安装',
  ahead: '本地版本较新', incompatible: '不兼容', unavailable: '此版本未编入',
};

export function matchesPlugin(item: SearchItem, query: string, group: string, state: string) {
  if (group && !item.groups.includes(group)) return false;
  if (state && !item.states.includes(state)) return false;
  const text = [...item.terms, ...item.groups.map(value => PLUGIN_FUNCTIONS[value]),
    ...item.states.map(value => PLUGIN_STATES[value])].join(' ').toLowerCase();
  return query.trim().toLowerCase().split(/\s+/).every(word => text.includes(word));
}

export function PluginFilterControls({ query, group, state, setQuery, setGroup, setState, groups, states, reset, status, placeholder = '搜索名称、ID、功能或格式' }: {
  query: string; group: string; state: string;
  setQuery: (value: string) => void; setGroup: (value: string) => void; setState: (value: string) => void;
  groups: Options | null; states: Options; reset: () => void; status?: string; placeholder?: string;
}) {
  return <div className="fl-plugin-filters">
    <label className="fl-plugin-search">
      <SearchIcon size={14} aria-hidden="true" />
      <input type="search" aria-label={placeholder} placeholder={placeholder} value={query}
        onChange={event => setQuery(event.target.value)} />
    </label>
    {groups && <select aria-label="功能分类" value={group} onChange={event => setGroup(event.target.value)}>
      <option value="">全部分类</option>
      {Object.entries(groups).map(([id,label]) => <option key={id} value={id}>{label}</option>)}
    </select>}
    <select aria-label="状态筛选" value={state} onChange={event => setState(event.target.value)}>
      <option value="">全部状态</option>
      {Object.entries(states).map(([id,label]) => <option key={id} value={id}>{label}</option>)}
    </select>
    {status && <span role="status">{status}</span>}
    {(query || group || state) && <button type="button" onClick={reset}><XIcon size={13} aria-hidden="true" /> 清除筛选</button>}
  </div>;
}

export function usePluginFilters<T>(items: readonly T[], describe: (item: T) => SearchItem,
  placeholder: string, groups: Options | null, states: Options) {
  const shared = useContext(PluginManagementContext);
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState('');
  const [state, setState] = useState('');
  const rows = items.map(item => ({ item, ...describe(item) }));
  const visible = rows.filter(row => matchesPlugin(row, shared?.query ?? query, shared?.group ?? group, shared?.state ?? state)).map(row => row.item);
  const withCounts = (labels: Options, key: 'groups' | 'states') =>
    Object.fromEntries(Object.entries(labels).map(([id,label]) => [id,label + ' (' + rows.filter(row => row[key].includes(id)).length + ')']));
  const controls = !shared && items.length > 0 && <PluginFilterControls query={query} group={group} state={state}
    setQuery={setQuery} setGroup={setGroup} setState={setState} groups={groups ? withCounts(groups,'groups') : null}
    states={withCounts(states,'states')} placeholder={placeholder}
    status={visible.length ? visible.length + ' / ' + items.length : '无匹配结果'}
    reset={() => { setQuery(''); setGroup(''); setState(''); }} />;
  return { visible, controls };
}
