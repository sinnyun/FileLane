import {
  ControlButton,
  Controls,
  useOptionsStore,
  useReactFlow,
  useReactFlowStoreApi,
  useViewportStore,
} from '@xyflow/react';
import { LockIcon, LockOpenIcon, MinusIcon, MinimizeIcon, PlusIcon } from '@shared/icons';

export function CanvasControls() {
  const { zoomIn, zoomOut, fitView } = useReactFlow();
  const { optionsStore } = useReactFlowStoreApi();
  const interactive = useOptionsStore(
    (s) => s.nodesDraggable || s.nodesConnectable || s.elementsSelectable,
  );
  const min = useOptionsStore((s) => s.minZoom);
  const max = useOptionsStore((s) => s.maxZoom);
  const atMin = useViewportStore((s) => s.transform[2] <= min);
  const atMax = useViewportStore((s) => s.transform[2] >= max);
  const action = interactive ? '锁定画布交互' : '解锁画布交互';
  return (
    <Controls aria-label="画布控制" showZoom={false} showFitView={false} showInteractive={false}>
      <ControlButton
        className="react-flow__controls-zoomin"
        title="放大"
        aria-label="放大"
        disabled={atMax}
        onClick={() => void zoomIn()}
      >
        <PlusIcon size={14} />
      </ControlButton>
      <ControlButton
        className="react-flow__controls-zoomout"
        title="缩小"
        aria-label="缩小"
        disabled={atMin}
        onClick={() => void zoomOut()}
      >
        <MinusIcon size={14} />
      </ControlButton>
      <ControlButton
        className="react-flow__controls-fitview"
        title="适应画布"
        aria-label="适应画布"
        onClick={() => void fitView()}
      >
        <MinimizeIcon size={14} />
      </ControlButton>
      <ControlButton
        className="react-flow__controls-interactive"
        title={action}
        aria-label={action}
        aria-pressed={!interactive}
        onClick={() =>
          optionsStore.setState({
            nodesDraggable: !interactive,
            nodesConnectable: !interactive,
            elementsSelectable: !interactive,
          })
        }
      >
        {interactive ? <LockOpenIcon size={14} /> : <LockIcon size={14} />}
      </ControlButton>
    </Controls>
  );
}
