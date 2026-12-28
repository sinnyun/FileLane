import { describe, expect, it } from 'vitest';
import { computeGuides } from '@realflow/core';
import type { AssistRect } from '@core/services/assist.service';
import { DEFAULT_GUIDE_THRESHOLD, realflowGuideComputer } from '../feature-flow-assist/logic/guides';

function freezeRects(rects: AssistRect[]): readonly AssistRect[] {
  return Object.freeze(rects.map((rect) => Object.freeze(rect)));
}

describe('indexed alignment guides match RealFlow', () => {
  it('preserves input order, distant collinear targets and ties at negative coordinates', () => {
    const rects = freezeRects([
      { x: -103, y: 90000, width: 10, height: 10 },
      { x: -97, y: -90000, width: 10, height: 10 },
      { x: 90000, y: -103, width: 10, height: 10 },
      { x: -90000, y: -97, width: 10, height: 10 },
      ...Array.from({ length: 640 }, (_, i) => ({
        x: 20000 + i * 20, y: 40000 + i * 20, width: 10, height: 10,
      })),
    ]);
    for (const moving of [
      { x: -100, y: -100, width: 10, height: 10 },
      { x: -108, y: -108, width: 16, height: 16 },
      { x: 20000, y: 40000, width: 0, height: 0 },
    ]) {
      for (const threshold of [0, 3, 6, 20]) {
        expect(realflowGuideComputer(moving, rects, threshold)).toEqual(computeGuides(moving, rects, threshold));
      }
    }
  });

  it('matches deterministic randomized rectangles and moving positions on a frozen snapshot', () => {
    let seed = 0x12345678;
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 0x100000000;
    };
    const coord = () => Math.round((random() - 0.5) * 4000);
    const size = () => Math.round(random() * 200);
    const rects = freezeRects(Array.from({ length: 1024 }, () => ({
      x: coord(), y: coord(), width: size(), height: size(),
    })));
    for (let i = 0; i < 150; i++) {
      const moving = { x: coord(), y: coord(), width: size(), height: size() };
      const threshold = i % 3 === 0 ? 0 : i % 3 === 1 ? 6 : 12;
      expect(realflowGuideComputer(moving, rects, threshold)).toEqual(computeGuides(moving, rects, threshold));
    }
    expect(realflowGuideComputer(rects[0]!, rects)).toEqual(computeGuides(rects[0]!, rects, DEFAULT_GUIDE_THRESHOLD));
  });

  it('falls back for mutable arrays and observes later changes', () => {
    const rects = Array.from({ length: 600 }, (_, i) => ({ x: i * 10, y: i * 10, width: 2, height: 2 }));
    const moving = { x: -20, y: -20, width: 2, height: 2 };
    realflowGuideComputer(moving, rects);
    rects[599] = { x: -20, y: -20, width: 2, height: 2 };
    expect(realflowGuideComputer(moving, rects)).toEqual(computeGuides(moving, rects, DEFAULT_GUIDE_THRESHOLD));
  });
});
