import { preference, toggle } from '@core/services/preference';
import type { FileBrowserViewMode } from '@core/file-browser';
const options = [
  { id: 'grid', label: '网格' },
  { id: 'details', label: '详细信息' },
  { id: 'list', label: '列表' },
  { id: 'masonry', label: '瀑布流' },
  { id: 'justified', label: '等高排列' },
] as const;
export const view = preference<FileBrowserViewMode>(
  'filelane.library.view',
  'grid',
  (raw) => options.find((o) => o.id === raw)?.id ?? 'grid',
);
export const zoomSize = preference<number>('filelane.library.zoom', 210, (raw) =>
  Number(raw) >= 90 && Number(raw) <= 320 ? Number(raw) : 210,
);
export const sidebar = toggle('filelane.library.left', '显示侧栏', true);
export const info = toggle('filelane.library.right', '显示信息面板', true);
export const librarySettings = {
  title: '项目库',
  description: '项目列表和项目内的文件共用视图设置。缩略图大小适用于网格、瀑布流和等高排列。',
  order: 40,
  reset: () => [view, zoomSize, sidebar, info].forEach((field) => field.reset()),
  fields: [
    {
      type: 'select' as const,
      label: '文件视图',
      options,
      get value() {
        return view.value;
      },
      subscribe: view.subscribe,
      change: (id: string) => view.change(options.find((o) => o.id === id)?.id ?? 'grid'),
    },
    Object.assign(zoomSize, { type: 'range' as const, label: '缩略图大小', min: 90, max: 320 }),
    sidebar,
    info,
  ],
};
