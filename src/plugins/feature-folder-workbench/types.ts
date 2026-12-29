import type { ComponentProps } from 'react';
import type { CanvasItem } from '@shared/domain';
import type { CanvasCoordinates } from '@core/services/ui.service';
import type { WorkbenchLayout } from './logic/layout';

export interface FolderWorkbenchDocument extends WorkbenchLayout {
  returns?: Record<string, Pick<CanvasItem, 'position' | 'size'>>;
  closed?: Record<string,string>;
}
export type WorkbenchOverlayCoordinates = CanvasCoordinates;
export type WorkbenchPointer = ComponentProps<'button'>['onPointerDown'];
