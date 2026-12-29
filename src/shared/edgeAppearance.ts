import type { Point2D, WorkspaceDocument } from './domain';

export const CANVAS_EDGE_APPEARANCE_KEY = 'canvasEdgeAppearance';
export const CANVAS_EDGE_DASH_PATTERN = '6 4';

export const EDGE_ROUTE_OPTIONS = [
  { id: 'default', label: '原有默认' },
  { id: 'polyline', label: '折线' },
  { id: 'rounded', label: '圆角折线' },
  { id: 'curve', label: '曲线' },
  { id: 'straight', label: '直线' },
] as const;
export type CanvasEdgeRoute = (typeof EDGE_ROUTE_OPTIONS)[number]['id'];
export type ExplicitCanvasEdgeRoute = Exclude<CanvasEdgeRoute, 'default'>;

export interface CanvasEdgeAppearance {
  readonly version: 1;
  readonly route: CanvasEdgeRoute;
  readonly dashed: boolean;
}

export interface EdgeAnchor extends Point2D {
  readonly side: 'left' | 'right' | 'top' | 'bottom';
}
export interface EdgeRouteGeometry {
  path: string;
  centerX: number;
  centerY: number;
}
/** Render-only geometry contract. The active canvas supplies its actual edge implementation. */
export type RouteCanvasEdge = (
  route: ExplicitCanvasEdgeRoute,
  source: EdgeAnchor,
  target: EdgeAnchor,
) => EdgeRouteGeometry;

const appearanceCache = new Map<string, CanvasEdgeAppearance>();
for (const { id: route } of EDGE_ROUTE_OPTIONS) {
  for (const dashed of [false, true]) {
    appearanceCache.set(route + ':' + dashed, Object.freeze({ version: 1, route, dashed }));
  }
}
export function canvasEdgeAppearance(route: CanvasEdgeRoute, dashed: boolean): CanvasEdgeAppearance {
  return appearanceCache.get(route + ':' + dashed)!;
}
export const DEFAULT_CANVAS_EDGE_APPEARANCE = canvasEdgeAppearance('default', false);

export function isCanvasEdgeRoute(value: unknown): value is CanvasEdgeRoute {
  return EDGE_ROUTE_OPTIONS.some(option => option.id === value);
}
export function isExplicitCanvasEdgeRoute(value: unknown): value is ExplicitCanvasEdgeRoute {
  return isCanvasEdgeRoute(value) && value !== 'default';
}
export function edgeRouteLabel(route: CanvasEdgeRoute): string {
  return EDGE_ROUTE_OPTIONS.find(option => option.id === route)?.label ?? EDGE_ROUTE_OPTIONS[0].label;
}

/** Older projects have no extension; their profile- and relation-specific routes stay intact. */
export function readCanvasEdgeAppearance(extensions: WorkspaceDocument['extensions']): CanvasEdgeAppearance {
  const value = extensions?.[CANVAS_EDGE_APPEARANCE_KEY];
  if (!value || typeof value !== 'object' || Array.isArray(value)) return DEFAULT_CANVAS_EDGE_APPEARANCE;
  const raw = value as Partial<Record<keyof CanvasEdgeAppearance, unknown>>;
  if (raw.version !== 1) return DEFAULT_CANVAS_EDGE_APPEARANCE;
  return canvasEdgeAppearance(isCanvasEdgeRoute(raw.route) ? raw.route : 'default', raw.dashed === true);
}

/** Preserve pre-existing dash semantics (e.g. analysis proposals) independently of the project style. */
export function edgeDashPattern(appearance: CanvasEdgeAppearance, semanticDash?: string): string | undefined {
  return semanticDash ?? (appearance.dashed ? CANVAS_EDGE_DASH_PATTERN : undefined);
}
