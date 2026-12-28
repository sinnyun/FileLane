import { indexGuides } from './guideIndex';
import { computeGuides } from '@realflow/core';
import type { Context } from 'cordis';
import type { GuideComputer, AssistRect } from '@core/services/assist.service';
import { unwrapService } from './services';

/** Default alignment snap distance in world pixels. */
export const DEFAULT_GUIDE_THRESHOLD = 6;

/**
 * RealFlow-backed guide computer: wraps `computeGuides` with a default
 * threshold so the assist service can snap dragged items to nearby rects.
 */
const indexes = new WeakMap<readonly AssistRect[], ReturnType<typeof indexGuides>>();
export const realflowGuideComputer: GuideComputer = (moving, others, threshold) => {
  if (others.length < 512 || !Object.isFrozen(others)) {
    return computeGuides(moving, others, threshold ?? DEFAULT_GUIDE_THRESHOLD);
  }
  let query = indexes.get(others);
  if (!query) {
    query = indexGuides(others);
    indexes.set(others, query);
  }
  return computeGuides(moving, query(moving), threshold ?? DEFAULT_GUIDE_THRESHOLD);
};

/**
 * Registers the alignment guide computer on `ctx.assist`. Returns the
 * disposer that unregisters it on plugin teardown.
 */
export function registerAlignmentGuides(ctx: Context): () => void {
  // Unwrap the traceable Cordis proxy: the core disposer compares the stored
  // callback against the argument by identity, which fails through the proxy.
  return unwrapService(ctx.assist).registerGuideComputer(realflowGuideComputer);
}
