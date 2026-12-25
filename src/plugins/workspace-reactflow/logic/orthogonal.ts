import { routeOrthogonal, type Side } from '@realflow/core';

export type OrthogonalSide = Side;

export interface ObstacleRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OrthogonalPathInput {
  sourceX: number;
  sourceY: number;
  sourceSide: OrthogonalSide;
  targetX: number;
  targetY: number;
  targetSide: OrthogonalSide;
  obstacles: readonly ObstacleRect[];
  padding?: number;
  stub?: number;
  bendPenalty?: number;
}

export interface OrthogonalPathResult {
  path: string;
  waypoints: Array<{ x: number; y: number }>;
  labelX: number;
  labelY: number;
}

/**
 * Maps a React Flow `Position` string (or enum value) onto RealFlow's side
 * vocabulary. Unknown values fall back to `right`.
 */
export function toOrthogonalSide(position: string | null | undefined): OrthogonalSide {
  switch (position) {
    case 'left':
    case 'top':
    case 'bottom':
    case 'right':
      return position;
    default:
      return 'right';
  }
}

export function pointsToSvgPath(points: readonly { x: number; y: number }[]): string {
  if (points.length === 0) {
    return '';
  }
  const [first, ...rest] = points;
  let d = `M ${round2(first.x)} ${round2(first.y)}`;
  for (const point of rest) {
    d += ` L ${round2(point.x)} ${round2(point.y)}`;
  }
  return d;
}

/**
 * Point halfway along the polyline measured by arc length — used to anchor the
 * edge label / toolbar so it sits on the line rather than at a waypoint.
 */
export function polylineMidpoint(points: readonly { x: number; y: number }[]): {
  x: number;
  y: number;
} {
  if (points.length === 0) {
    return { x: 0, y: 0 };
  }
  if (points.length === 1) {
    return { x: points[0].x, y: points[0].y };
  }
  let total = 0;
  const lengths: number[] = [];
  for (let i = 1; i < points.length; i += 1) {
    const length =
      Math.abs(points[i].x - points[i - 1].x) + Math.abs(points[i].y - points[i - 1].y);
    lengths.push(length);
    total += length;
  }
  if (total <= 0) {
    return { x: points[0].x, y: points[0].y };
  }
  let remaining = total / 2;
  for (let i = 0; i < lengths.length; i += 1) {
    const length = lengths[i];
    if (remaining <= length) {
      const ratio = length === 0 ? 0 : remaining / length;
      return {
        x: points[i].x + (points[i + 1].x - points[i].x) * ratio,
        y: points[i].y + (points[i + 1].y - points[i].y) * ratio,
      };
    }
    remaining -= length;
  }
  const last = points[points.length - 1];
  return { x: last.x, y: last.y };
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Builds an obstacle-avoiding orthogonal SVG path using RealFlow's Hanan-grid
 * A* router. Falls back to a simple elbow path if routing throws.
 */
export function buildOrthogonalPath(input: OrthogonalPathInput): OrthogonalPathResult {
  const source = { x: input.sourceX, y: input.sourceY };
  const target = { x: input.targetX, y: input.targetY };
  let waypoints: Array<{ x: number; y: number }>;
  try {
    waypoints = routeOrthogonal({
      source,
      sourceSide: input.sourceSide,
      target,
      targetSide: input.targetSide,
      obstacles: input.obstacles.map((obstacle) => ({ ...obstacle })),
      padding: input.padding ?? 12,
      stub: input.stub ?? 22,
      bendPenalty: input.bendPenalty ?? 12,
    });
  } catch {
    waypoints = [source, target];
  }
  if (!Array.isArray(waypoints) || waypoints.length < 2) {
    waypoints = [source, target];
  }
  const midpoint = polylineMidpoint(waypoints);
  return {
    path: pointsToSvgPath(waypoints),
    waypoints,
    labelX: midpoint.x,
    labelY: midpoint.y,
  };
}

/**
 * Converts React Flow nodes (absolute positions + measured sizes) into
 * obstacle rects, excluding the edge's own endpoints.
 */
export function collectObstacleRects(
  nodes: readonly {
    id: string;
    position: { x: number; y: number };
    measured?: { width?: number; height?: number };
    width?: number;
    height?: number;
  }[],
  excludeIds: ReadonlySet<string>,
): ObstacleRect[] {
  const rects: ObstacleRect[] = [];
  for (const node of nodes) {
    if (excludeIds.has(node.id)) {
      continue;
    }
    const width = node.measured?.width ?? node.width ?? 0;
    const height = node.measured?.height ?? node.height ?? 0;
    if (width <= 0 || height <= 0) {
      continue;
    }
    rects.push({ x: node.position.x, y: node.position.y, width, height });
  }
  return rects;
}
