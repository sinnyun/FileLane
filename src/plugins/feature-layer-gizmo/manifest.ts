import type { PluginManifest } from '@core/kernel/types';

export const featureLayerGizmoManifest: PluginManifest = {
  id: 'feature-layer-gizmo',
  name: '图层变换控件',
  version: '0.1.0',
  category: 'feature',
  description:
    '引擎无关的选择叠加层，提供包围盒、四角缩放手柄、尺寸指示及多选对齐操作。',
  defaultEnabled: true,
};
