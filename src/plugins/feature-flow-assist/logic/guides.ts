import { computeGuides } from '@realflow/core';
import type { Context } from 'cordis';
import type { GuideComputer } from '@core/services/assist.service';
import { unwrapService } from './services';

/** Default alignment snap distance in world pixels. */
export const DEFAULT_GUIDE_THRESHOLD = 6;

/**
 * RealFlow-backed guide computer: wraps `computeGuides` with a default
 * threshold so the assist service can snap dragged items to nearby rects.
 */
export const realflowGuideComputer: GuideComputer = (moving, others, threshold) =>
  computeGuides(moving, others, threshold ?? DEFAULT_GUIDE_THRESHOLD);

/**
 * Registers the alignment guide computer on `ctx.assist`. Returns the
 * disposer that unregisters it on plugin teardown.
 */
export function registerAlignmentGuides(ctx: Context): () => void {
  // Unwrap the traceable Cordis proxy: the core disposer compares the stored
  // callback against the argument by identity, which fails through the proxy.
  return unwrapService(ctx.assist).registerGuideComputer(realflowGuideComputer);
}
