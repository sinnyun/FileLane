import { memo, useMemo, type CSSProperties, type ReactNode } from 'react';
import {
  BaseEdge,
  EdgeToolbar,
  getBezierPath,
  getSmoothStepPath,
  useNodes,
  type EdgeProps,
  type Node,
} from '@xyflow/react';
import {
  getSmartEdge,
  pathfindingAStarDiagonal,
  pathfindingJumpPointNoDiagonal,
  svgDrawSmoothLinePath,
  svgDrawStraightLinePath,
} from '@integratorivan/react-flow-smart-edge';
import { cycleRelationKind, readRelationEdgeData, RELATION_KIND_COLORS } from '../logic/edgeMeta';
import { buildOrthogonalPath, collectObstacleRects, toOrthogonalSide } from '../logic/orthogonal';
import { useWorkspaceActions } from '../types/workspaceActions';
import type { CanvasFlowEdge } from '../types';

type EdgeViewProps = EdgeProps<CanvasFlowEdge>;

const FALLBACK_COLOR = '#7c8599';

/**
 * React Flow v13 sets `measured` via its ResizeObserver path. Smart-edge only
 * reads `node.measured`, so fill it from the explicit width/height we already
 * set on every node — routing stays obstacle-aware even before the first
 * resize observation fires.
 */
function useSmartNodes(): Node[] {
  const nodes = useNodes();
  return useMemo(
    () =>
      nodes.map((node) => {
        const width = node.measured?.width ?? node.width;
        const height = node.measured?.height ?? node.height;
        if (
          width !== undefined &&
          height !== undefined &&
          (node.measured?.width === undefined || node.measured?.height === undefined)
        ) {
          return { ...node, measured: { width, height } };
        }
        return node;
      }),
    [nodes],
  );
}

interface RoutedEdgeProps {
  id: string;
  path: string;
  centerX: number;
  centerY: number;
  selected: boolean;
  data: unknown;
  label: ReactNode;
  labelStyle?: CSSProperties;
  markerStart?: string;
  markerEnd?: string;
  style?: CSSProperties;
  interactionWidth?: number;
}

/**
 * Shared rendering for every routed edge: the SVG path + label via BaseEdge,
 * plus a floating action toolbar anchored at the path midpoint when selected.
 */
const RoutedEdge = memo(function RoutedEdge({
  id,
  path,
  centerX,
  centerY,
  selected,
  data,
  label,
  labelStyle,
  markerStart,
  markerEnd,
  style,
  interactionWidth,
}: RoutedEdgeProps) {
  const actions = useWorkspaceActions();
  const meta = readRelationEdgeData(data);
  const color = meta ? RELATION_KIND_COLORS[meta.kind] : FALLBACK_COLOR;

  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        label={label}
        labelStyle={{ fill: color, fontSize: 10, fontWeight: 600, ...labelStyle }}
        labelShowBg
        labelBgStyle={{
          fill: 'var(--card, #14161b)',
          fillOpacity: 0.92,
          stroke: color,
          strokeOpacity: 0.45,
        }}
        labelBgPadding={[5, 2]}
        labelBgBorderRadius={4}
        markerStart={markerStart}
        markerEnd={markerEnd}
        style={style}
        interactionWidth={interactionWidth}
      />
      {selected && meta ? (
        <EdgeToolbar
          edgeId={id}
          x={centerX}
          y={centerY}
          isVisible
          className="fl-rf-edge-toolbar nodrag nopan"
          data-edge-kind={meta.kind}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
        >
          <button
            type="button"
            className="fl-rf-edge-btn fl-rf-edge-btn--kind"
            data-kind={meta.kind}
            title={`Relation kind: ${meta.kind} (click to cycle)`}
            style={{ borderColor: color, color }}
            onClick={() => {
              actions.setRelationKind(meta.relationId, cycleRelationKind(meta.kind));
            }}
          >
            {meta.kind}
          </button>
          <button
            type="button"
            className="fl-rf-edge-btn fl-rf-edge-btn--insert"
            title="Insert node on connection"
            aria-label="Insert node on connection"
            onClick={() => {
              actions.insertOnRelation(meta.relationId, { x: centerX, y: centerY });
            }}
          >
            +
          </button>
          <button
            type="button"
            className="fl-rf-edge-btn fl-rf-edge-btn--delete"
            title="Delete connection"
            aria-label="Delete connection"
            onClick={() => {
              actions.removeRelation(meta.relationId);
            }}
          >
            ×
          </button>
        </EdgeToolbar>
      ) : null}
    </>
  );
});

function edgeLabelProps(
  props: EdgeViewProps,
): Pick<
  RoutedEdgeProps,
  | 'selected'
  | 'data'
  | 'label'
  | 'labelStyle'
  | 'markerStart'
  | 'markerEnd'
  | 'style'
  | 'interactionWidth'
> {
  return {
    selected: Boolean(props.selected),
    data: props.data,
    label: props.label,
    labelStyle: props.labelStyle,
    markerStart: props.markerStart,
    markerEnd: props.markerEnd,
    style: props.style,
    interactionWidth: props.interactionWidth,
  };
}

interface SmartRouteResult {
  path: string;
  centerX: number;
  centerY: number;
}

function useSmartRoute(props: EdgeViewProps, mode: 'bezier' | 'step'): SmartRouteResult {
  const nodes = useSmartNodes();
  const { sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition } = props;

  return useMemo(() => {
    const smart = getSmartEdge({
      nodes,
      sourceX,
      sourceY,
      sourcePosition,
      targetX,
      targetY,
      targetPosition,
      options:
        mode === 'bezier'
          ? {
              drawEdge: svgDrawSmoothLinePath,
              generatePath: pathfindingAStarDiagonal,
              gridRatio: 10,
              nodePadding: 10,
            }
          : {
              drawEdge: svgDrawStraightLinePath,
              generatePath: pathfindingJumpPointNoDiagonal,
              gridRatio: 10,
              nodePadding: 10,
            },
    });
    if (smart) {
      return {
        path: smart.svgPathString,
        centerX: smart.edgeCenterX,
        centerY: smart.edgeCenterY,
      };
    }
    // Fallback when pathfinding fails (e.g. grid too large or endpoint inside
    // an obstacle): plain bezier for `smart`, orthogonal step for `smartStep`.
    if (mode === 'bezier') {
      const [path, labelX, labelY] = getBezierPath({
        sourceX,
        sourceY,
        sourcePosition,
        targetX,
        targetY,
        targetPosition,
      });
      return { path, centerX: labelX, centerY: labelY };
    }
    const [path, labelX, labelY] = getSmoothStepPath({
      sourceX,
      sourceY,
      sourcePosition,
      targetX,
      targetY,
      targetPosition,
      borderRadius: 0,
    });
    return { path, centerX: labelX, centerY: labelY };
  }, [nodes, mode, sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition]);
}

/** `link` relation: obstacle-avoiding smooth bezier (smart-edge). */
export const SmartBezierEdgeView = memo(function SmartBezierEdgeView(props: EdgeViewProps) {
  const route = useSmartRoute(props, 'bezier');
  return (
    <RoutedEdge
      id={props.id}
      path={route.path}
      centerX={route.centerX}
      centerY={route.centerY}
      {...edgeLabelProps(props)}
    />
  );
});

/** `reference` relation: obstacle-avoiding step/orthogonal route (smart-edge). */
export const SmartStepEdgeView = memo(function SmartStepEdgeView(props: EdgeViewProps) {
  const route = useSmartRoute(props, 'step');
  return (
    <RoutedEdge
      id={props.id}
      path={route.path}
      centerX={route.centerX}
      centerY={route.centerY}
      {...edgeLabelProps(props)}
    />
  );
});

/** `contains` relation: built-in smoothstep geometry with edge toolbar. */
export const SmoothStepEdgeView = memo(function SmoothStepEdgeView(props: EdgeViewProps) {
  const { sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition } = props;
  const [path, labelX, labelY] = useMemo(
    () =>
      getSmoothStepPath({
        sourceX,
        sourceY,
        sourcePosition,
        targetX,
        targetY,
        targetPosition,
        borderRadius: 12,
      }),
    [sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition],
  );
  return (
    <RoutedEdge
      id={props.id}
      path={path}
      centerX={labelX}
      centerY={labelY}
      {...edgeLabelProps(props)}
    />
  );
});

/** `derived` relation: RealFlow orthogonal A* routing around node obstacles. */
export const OrthogonalEdgeView = memo(function OrthogonalEdgeView(props: EdgeViewProps) {
  const { id, source, target, sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition } =
    props;
  const nodes = useNodes();
  const obstacles = useMemo(
    () => collectObstacleRects(nodes, new Set([source, target])),
    [nodes, source, target],
  );
  const route = useMemo(
    () =>
      buildOrthogonalPath({
        sourceX,
        sourceY,
        sourceSide: toOrthogonalSide(sourcePosition),
        targetX,
        targetY,
        targetSide: toOrthogonalSide(targetPosition),
        obstacles,
      }),
    [sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition, obstacles],
  );
  return (
    <RoutedEdge
      id={id}
      path={route.path}
      centerX={route.labelX}
      centerY={route.labelY}
      {...edgeLabelProps(props)}
    />
  );
});
