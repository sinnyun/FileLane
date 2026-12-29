import {
  ConnectionLineType, Position, getBezierPath, getSmoothStepPath, getStraightPath,
} from '@xyflow/react';
import type { CanvasEdgeRoute, EdgeAnchor, RouteCanvasEdge } from '@shared/edgeAppearance';

/** The same installed engine helpers are used for regular edges and world overlays.
 * Explicit styles intentionally do not run the legacy obstacle search; the Default
 * choice preserves the original smart-router behavior and effective profile. */
const position: Record<EdgeAnchor['side'], Position> = {
  left: Position.Left, right: Position.Right, top: Position.Top, bottom: Position.Bottom,
};

export const routeCanvasEdge: RouteCanvasEdge = (route, source, target) => {
  const input = {
    sourceX: source.x, sourceY: source.y, sourcePosition: position[source.side],
    targetX: target.x, targetY: target.y, targetPosition: position[target.side],
  };
  const [path, centerX, centerY] = route === 'straight' ? getStraightPath(input) :
    route === 'curve' ? getBezierPath(input) :
    getSmoothStepPath({ ...input, borderRadius: route === 'rounded' ? 12 : 0 });
  return { path, centerX, centerY };
};

/** The native connection gesture keeps its actual hit-testing and follows the chosen style. */
export function previewConnectionLineType(route: CanvasEdgeRoute): ConnectionLineType | undefined {
  switch (route) {
    case 'polyline': return ConnectionLineType.Step;
    case 'rounded': return ConnectionLineType.SmoothStep;
    case 'curve': return ConnectionLineType.Bezier;
    case 'straight': return ConnectionLineType.Straight;
    default: return undefined;
  }
}
