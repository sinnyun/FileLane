import { EyeIcon, FolderOpenIcon, LayoutDashboardIcon, ListChecksIcon, MoreHorizontalIcon, SearchIcon } from '@shared/icons';
import { choice, toggle } from './preference';
import type { SettingsSection, SettingField } from './ui.service';

const flag = (key: string, label: string, initial = true) =>
  toggle('filelane.files.' + key, label, initial);
export const extensions = flag('extensions', '显示文件扩展名');
export const confirmDelete = flag('confirmDelete', '移入回收站前确认', false);
export const confirmMove = flag('confirmMove', '移动文件前确认', false);
export const warnExtension = flag('warnExtension', '更改文件扩展名前确认', false);
export const selectExtension = flag('selectExtension', '重命名时选中扩展名', false);
export const toolbar = {
  create: flag('bar.create', '新建文件夹'),
  clipboard: flag('bar.clipboard', '复制、剪切与粘贴'),
  edit: flag('bar.edit', '重命名与删除'),
  dual: flag('bar.dual', '双栏操作'),
  tools: flag('bar.tools', '文件工具'),
  project: flag('bar.project', '添加画布参考与设为项目'),
};
export const menu = {
  reveal: flag('menu.reveal', '在资源管理器中显示'),
  favorite: flag('menu.favorite', '加入或取消收藏'),
  project: flag('menu.project', '设为项目'),
  transfer: flag('menu.transfer', '复制或移动到对侧栏'),
  permanent: flag('menu.permanent', '永久删除'),
};
export const mediaPreview = flag('mediaPreview', '预览面板显示缩略图');
export const showMetadata = flag('metadata', '预览面板显示文件属性');
export const autoplay = flag('autoplay', '快速预览自动播放音视频', false);
export const prewarmThumbs = flag('prewarm', '后台预热项目缩略图');
export const searchLimit = choice('filelane.search.limit', '搜索结果上限', '100', {
  '50': '50 条',
  '100': '100 条',
  '250': '250 条',
  '500': '500 条',
});
export const indexBuild = flag('excludeBuild', '排除构建目录（dist、build、target）', false);
export const indexTemp = flag('excludeTemp', '排除临时目录（tmp、temp、__pycache__）', false);
export function excludedDirectories() {
  return [
    ...(indexBuild.value ? ['dist', 'build', 'target'] : []),
    ...(indexTemp.value ? ['tmp', 'temp', '__pycache__'] : []),
  ];
}

function binding(id: string, label: string, primary: string, alternative: string) {
  const field = choice<string>('filelane.shortcuts.' + id, label, primary, {
    [primary]: primary,
    [alternative]: alternative,
    off: '禁用',
  });
  return Object.assign(field, {
    matches(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>) {
      const key = e.key === ' ' ? 'Space' : e.key.length === 1 ? e.key.toUpperCase() : e.key;
      return (
        field.value !== 'off' &&
        field.value ===
          [
            e.ctrlKey || e.metaKey ? 'Ctrl' : '',
            e.altKey ? 'Alt' : '',
            e.shiftKey ? 'Shift' : '',
            key,
          ]
            .filter(Boolean)
            .join('+')
      );
    },
    getHint: () => (field.value === 'off' ? '' : ' (' + field.value + ')'),
  });
}
export const shortcuts = {
  rename: binding('rename', '重命名', 'F2', 'Shift+F2'),
  refresh: binding('refresh', '刷新', 'F5', 'Ctrl+R'),
  preview: binding('preview', '快速预览', 'Space', 'F3'),
  create: binding('create', '新建文件夹', 'Ctrl+Shift+N', 'F7'),
};
function section(
  id: string,
  title: string,
  order: number,
  icon: NonNullable<SettingsSection['icon']>,
  description: string,
  fields: (SettingField & { reset: () => void })[],
): SettingsSection {
  return { id, title, order, icon, description, fields, reset: () => fields.forEach((f) => f.reset()) };
}
export const fileSections = [
  section('file-actions', '文件操作', 22, FolderOpenIcon, '扩展名显示只影响文件列表。永久删除始终需要确认。', [
    extensions,
    selectExtension,
    warnExtension,
    confirmDelete,
    confirmMove,
  ]),
  section(
    'file-keys',
    '快捷键',
    23,
    ListChecksIcon,
    '用于文件列表、分栏列及文件菜单。快速预览快捷键也用于画布。',
    Object.values(shortcuts),
  ),
  section(
    'file-bar',
    '工具栏',
    24,
    LayoutDashboardIcon,
    '选择文件浏览顶部显示的命令组。隐藏按钮不会关闭快捷键。',
    Object.values(toolbar),
  ),
  section(
    'file-menu',
    '右键菜单',
    26,
    MoreHorizontalIcon,
    '控制 FileLane 文件菜单中的命令。Windows 原生菜单保持不变。',
    Object.values(menu),
  ),
  section('file-preview', '预览', 27, EyeIcon, '快速预览播放偏好用于桌面独立预览窗口。', [
    mediaPreview,
    showMetadata,
    autoplay,
  ]),
  section(
    'file-search',
    '搜索与索引',
    28,
    SearchIcon,
    '结果上限用于项目搜索和 Windows Search。目录排除用于桌面端下次项目全量扫描，不修改系统索引。',
    [searchLimit, indexBuild, indexTemp],
  ),
];
