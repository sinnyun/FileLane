import { Columns2Icon } from '@shared/icons';
import { choice, preference, toggle } from '../../services/preference';
import type { SettingsSection } from '../../services/ui.service';

export const restoreTabs = toggle('filelane.browser.restore', '启动时恢复上次的标签页', true);
export const fullPath = toggle('filelane.browser.fullPath', '标签显示完整路径', false);
export const newTabFolders = toggle(
  'filelane.browser.newTabFolders',
  '在新标签页打开文件夹',
  false,
);
export const defaultView = choice('filelane.browser.view', '默认视图', 'details', {
  details: '详情',
  grid: '网格',
  list: '列表',
  masonry: '瀑布流',
  justified: '等高排列',
});
export const defaultSort = choice('filelane.browser.sort', '默认排序依据', 'name', {
  name: '名称',
  mtime: '修改时间',
  size: '大小',
  type: '类型',
});
export const defaultDirection = choice('filelane.browser.direction', '默认排序方向', 'asc', {
  asc: '升序',
  desc: '降序',
});
export const defaultGroup = choice('filelane.browser.group', '默认分组', 'none', {
  none: '不分组',
  type: '按类型',
  time: '按时间',
  name: '按名称',
  folder: '按文件夹',
});
export const defaultZoom = Object.assign(
  preference<number>('filelane.browser.zoom', 140, (raw) => {
    const n = Number(raw);
    return Number.isInteger(n) && n >= 90 && n <= 320 ? n : 140;
  }),
  { type: 'range' as const, label: '默认缩略图大小', min: 90, max: 320 },
);

const fields = [
  restoreTabs,
  fullPath,
  newTabFolders,
  defaultView,
  defaultSort,
  defaultDirection,
  defaultGroup,
  defaultZoom,
];
export const tabSettings: SettingsSection = {
  id: 'browser-tabs',
  title: '标签页',
  icon: Columns2Icon,
  order: 21,
  description:
    '单栏和双栏浏览时可在新标签页打开文件夹。默认视图、排序、分组和缩略图大小只用于新标签页。',
  fields,
  reset: () => fields.forEach((field) => field.reset()),
};
