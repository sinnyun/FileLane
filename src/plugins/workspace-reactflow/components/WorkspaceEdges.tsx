import { PlusIcon, XIcon, LinkIcon } from '@shared/icons';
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
import {
  buildOrthogonalPath,
  collectObstacleRects,
  computeEdgeCorridor,
  rectIntersectsCorridor,
  toOrthogonalSide,
} from '../logic/orthogonal';
import { useWorkspaceActions } from '../types/workspaceActions';
import type { CanvasFlowEdge } from '../types';
import { routeCanvasEdge } from '../logic/edgeAppearanceGeometry';
import { isExplicitCanvasEdgeRoute } from '@shared/edgeAppearance';

type EdgeViewProps = EdgeProps<CanvasFlowEdge>;

const FALLBACK_COLOR = '#7c8599';
const SMART_CORRIDOR_MARGIN = 64;

function toMeasuredNode(node: Node): Node {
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
            title={`关系类型：${meta.kind}（点击切换）`}
            style={{ borderColor: color, color }}
            onClick={() => {
              actions.setRelationKind(meta.relationId, cycleRelationKind(meta.kind));
            }}
          >
            <LinkIcon size={11} aria-hidden="true" />{meta.kind}
          </button>
          <button
            type="button"
            className="fl-rf-edge-btn fl-rf-edge-btn--insert"
            title="在连线上插入节点"
            aria-label="在连线上插入节点"
            onClick={() => {
              actions.insertOnRelation(meta.relationId, { x: centerX, y: centerY });
            }}
          ><PlusIcon size={14} /></button>
          <button
            type="button"
            className="fl-rf-edge-btn fl-rf-edge-btn--delete"
            title="删除连线"
            aria-label="删除连线"
            onClick={() => {
              actions.removeRelation(meta.relationId);
            }}
          >
            <XIcon size={14} />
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

function computeFastFallback(
  mode: 'bezier' | 'step',
  sourceX: number,
  sourceY: number,
  sourcePosition: EdgeViewProps['sourcePosition'],
  targetX: number,
  targetY: number,
  targetPosition: EdgeViewProps['targetPosition'],
): SmartRouteResult {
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
}

function useSmartRoute(props: EdgeViewProps, mode: 'bezier' | 'step'): SmartRouteResult {
  const nodes = useNodes();
  const { source, target, sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition } =
    props;

  // 1) Active drag fast-path + corridor obstacle culling:
  //    - While dragging, skip expensive A* grid searches for 60fps interaction;
  //      full obstacle-avoiding route snaps cleanly on drag stop.
  //    - When stationary, only feed obstacles inside this edge's padded corridor.
  //      If 0 obstacles intersect the corridor, skip A* entirely (O(1) fallback).
  const { isDragging, corridorNodes } = useMemo(() => {
    let dragging = false;
    const corridor = computeEdgeCorridor(sourceX, sourceY, targetX, targetY, SMART_CORRIDOR_MARGIN);
    const filtered: Node[] = [];
    for (const node of nodes) {
      if (node.dragging) {
        dragging = true;
      }
      if (node.id === source || node.id === target) {
        continue;
      }
      const width = node.measured?.width ?? node.width ?? 0;
      const height = node.measured?.height ?? node.height ?? 0;
      if (width <= 0 || height <= 0) {
        continue;
      }
      if (
        rectIntersectsCorridor(
          { x: node.position.x, y: node.position.y, width, height },
          corridor,
        )
      ) {
        filtered.push(toMeasuredNode(node));
      }
    }
    return { isDragging: dragging, corridorNodes: filtered };
  }, [nodes, source, target, sourceX, sourceY, targetX, targetY]);

  return useMemo(() => {
    if (isDragging || corridorNodes.length === 0) {
      return computeFastFallback(
        mode,
        sourceX,
        sourceY,
        sourcePosition,
        targetX,
        targetY,
        targetPosition,
      );
    }
    const smart = getSmartEdge({
      nodes: corridorNodes,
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
              gridRatio: 12,
              nodePadding: 10,
            }
          : {
              drawEdge: svgDrawStraightLinePath,
              generatePath: pathfindingJumpPointNoDiagonal,
              gridRatio: 12,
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
    return computeFastFallback(
      mode,
      sourceX,
      sourceY,
      sourcePosition,
      targetX,
      targetY,
      targetPosition,
    );
  }, [isDragging, corridorNodes, mode, sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition]);
}

/** Explicit presentation modes share one renderer, keeping the same hit path,
 * markers, selection toolbar and insertion semantics across all four shapes. */
export const AppearanceEdgeView = memo(function AppearanceEdgeView(props: EdgeViewProps) {
  const { sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition } = props;
  const value = props.data?.appearanceRoute;
  const mode = isExplicitCanvasEdgeRoute(value) ? value : 'curve';
  const route = useMemo(() => routeCanvasEdge(mode,
    { x: sourceX, y: sourceY, side: sourcePosition },
    { x: targetX, y: targetY, side: targetPosition },
  ), [mode, sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition]);
  return <RoutedEdge id={props.id} path={route.path} centerX={route.centerX} centerY={route.centerY}
    {...edgeLabelProps(props)} />;
});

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

/** `derived` relation: RealFlow orthogonal A* routing around corridor obstacles. */
export const OrthogonalEdgeView = memo(function OrthogonalEdgeView(props: EdgeViewProps) {
  const { id, source, target, sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition } =
    props;
  const nodes = useNodes();
  const { isDragging, obstacles } = useMemo(() => {
    const dragging = nodes.some((n) => n.dragging);
    if (dragging) {
      return { isDragging: true, obstacles: [] };
    }
    const corridor = computeEdgeCorridor(sourceX, sourceY, targetX, targetY, 96);
    return {
      isDragging: false,
      obstacles: collectObstacleRects(nodes, new Set([source, target]), corridor),
    };
  }, [nodes, source, target, sourceX, sourceY, targetX, targetY]);
  const route = useMemo(() => {
    if (isDragging) {
      const [path, labelX, labelY] = getSmoothStepPath({
        sourceX,
        sourceY,
        sourcePosition,
        targetX,
        targetY,
        targetPosition,
        borderRadius: 4,
      });
      return { path, labelX, labelY };
    }
    return buildOrthogonalPath({
      sourceX,
      sourceY,
      sourceSide: toOrthogonalSide(sourcePosition),
      targetX,
      targetY,
      targetSide: toOrthogonalSide(targetPosition),
      obstacles,
    });
  }, [isDragging, sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition, obstacles]);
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
