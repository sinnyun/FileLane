import { toggle } from '../services/preference';

export const projectTree = toggle('filelane.project.tree', '显示目录树', true);
export const projectSidebar = toggle('filelane.project.sidebar', '显示侧边栏', true);
