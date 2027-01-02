import { useState } from 'react';
import './PluginFilters.css';

type Options = Record<string, string>;
export interface SearchItem {
  terms: (string | null | undefined)[];
  groups: string[];
  states: string[];
}

export function matchesPlugin(item: SearchItem, query: string, group: string, state: string) {
  if (group && !item.groups.includes(group)) return false;
  if (state && !item.states.includes(state)) return false;
  const text = item.terms.join(' ').toLowerCase();
  return query.trim().toLowerCase().split(/\s+/).every(word => text.includes(word));
}

export function usePluginFilters<T>(items: readonly T[], describe: (item: T) => SearchItem,
  placeholder: string, groups: Options | null, states: Options) {
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState('');
  const [state, setState] = useState('');
  const rows = items.map(item => ({ item, ...describe(item) }));
  const visible = rows.filter(row => matchesPlugin(row, query, group, state)).map(row => row.item);
  const options = (labels: Options, key: 'groups' | 'states') =>
    Object.entries(labels).map(([id, label]) =>
      <option key={id} value={id}>{label} ({rows.filter(row => row[key].includes(id)).length})</option>);
  const controls = items.length > 0 && <div className="fl-plugin-filters">
    <input type="search" aria-label={placeholder} placeholder={placeholder} value={query}
      onChange={event => setQuery(event.target.value)} />
    {groups && <select aria-label="功能分类" value={group} onChange={event => setGroup(event.target.value)}>
      <option value="">全部分类</option>{options(groups, 'groups')}
    </select>}
    <select aria-label="状态筛选" value={state} onChange={event => setState(event.target.value)}>
      <option value="">全部状态</option>{options(states, 'states')}
    </select>
    <span role="status">{visible.length ? visible.length + ' / ' + items.length : '无匹配结果'}</span>
    {(query || group || state) && <button type="button" onClick={() => {
      setQuery(''); setGroup(''); setState('');
    }}>清除筛选</button>}
  </div>;
  return { visible, controls };
}
