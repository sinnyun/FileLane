import type {CanvasItem} from '@shared/domain';
import {QuickPeekPopover, type QuickPeekPopoverProps} from './QuickPeekPopover';

export type SideExpandFrameProps = Omit<QuickPeekPopoverProps,
  'item'|'mode'|'anchorX'|'anchorY'|'onModeChange'|'onSelectVersion'|'docked'|'onDockChange'
> & {folder:CanvasItem};

/** Entry point for older callers that open the directory directly at the right edge. */
export function SideExpandFrame({folder,...props}: SideExpandFrameProps){
  return <QuickPeekPopover {...props} item={folder} mode="folder" docked anchorX={0} anchorY={0}
    onModeChange={()=>{}} onSelectVersion={()=>{}} />;
}
