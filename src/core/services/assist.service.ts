import { Service, type Context } from 'cordis';

export interface AssistRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AssistGuide {
  axis: 'x' | 'y';
  value: number;
  from: number;
  to: number;
}

export interface SnapResult {
  dx: number;
  dy: number;
  guides: AssistGuide[];
}

/**
 * Pure function that compares the moving rect's edges/centers against other
 * rects and returns a snap correction plus guide lines (in world coordinates).
 */
export type GuideComputer = (
  moving: AssistRect,
  others: readonly AssistRect[],
  threshold?: number,
) => SnapResult;

interface GuideEntry {
  computer: GuideComputer;
}

/**
 * Renderer-agnostic registry for canvas assist capabilities contributed by
 * feature plugins (e.g. Figma-style alignment guides from RealFlow).
 *
 * Registrations are tracked by unique entry token rather than by callback
 * identity, because Cordis wraps arguments passed through `ctx` services in
 * traceable proxies (two proxies of the same function are not `===`).
 */
export class AssistService extends Service {
  private readonly entries: Set<GuideEntry> = new Set();

  constructor(ctx: Context) {
    super(ctx, 'assist', true);
  }

  registerGuideComputer(computer: GuideComputer): () => void {
    const entry: GuideEntry = { computer };
    this.entries.add(entry);
    return () => {
      this.entries.delete(entry);
    };
  }

  hasGuideComputer(): boolean {
    return this.entries.size > 0;
  }

  computeGuides(moving: AssistRect, others: readonly AssistRect[], threshold = 6): SnapResult {
    // The most recently registered computer wins (e.g. a plugin overriding
    // the default provider); older registrations remain as fallback.
    let computer: GuideComputer | null = null;
    for (const entry of this.entries) {
      computer = entry.computer;
    }
    if (!computer) {
      return { dx: 0, dy: 0, guides: [] };
    }
    return computer(moving, others, threshold);
  }
}
