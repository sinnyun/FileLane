import type { PaneFrame } from './layoutModel';

/** Visual identity belongs to the workbench's top-level directory reference,
 * not its position or semantic/file relations. The same family is inherited by
 * nested directories; a weaker title tint plus a depth label distinguishes them.
 */
export interface WorkbenchFolderColor {
  readonly rootId: string;
  readonly family: string;
  readonly depth: number;
  readonly depthLabel: string;
  /** Solid identity mark; intended for a narrow strip / group outline. */
  readonly accent: string;
  /** Theme-relative, deliberately restrained title bar background. */
  readonly header: string;
  /** Theme-relative outline, never applied to thumbnails. */
  readonly border: string;
}

const PALETTE = [
  { family: 'blue', accent: '#527ed7' },
  { family: 'violet', accent: '#9468cc' },
  { family: 'green', accent: '#3d9b6c' },
  { family: 'amber', accent: '#b78123' },
  { family: 'rose', accent: '#c75b92' },
  { family: 'cyan', accent: '#168cae' },
  { family: 'red', accent: '#cc6269' },
  { family: 'indigo', accent: '#6d72cc' },
  { family: 'teal', accent: '#259b91' },
  { family: 'orange', accent: '#c9763e' },
  { family: 'lime', accent: '#84982f' },
  { family: 'plum', accent: '#aa63b7' },
] as const;

interface Slot { index: number; variant: number }
interface Family { family: string; accent: string }
type ColorFrame = Pick<PaneFrame, 'pane' | 'parentId' | 'depth'>;
const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** UTF-16 FNV-1a, using explicit 32-bit arithmetic for reload/platform stability. */
function hashId(id: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    hash = Math.imul(hash ^ id.charCodeAt(i), 0x01000193);
  }
  return hash >>> 0;
}

function allocate(roots: readonly string[]): Map<string, Slot> {
  const assigned = new Map<string, Slot>();
  const counts = Array.from({ length: PALETTE.length }, () => 0);
  const collisions: string[] = [];
  // Assign all uncontested preferred buckets before probing for collisions.
  // Sorting by ID, rather than by geometric/display order, makes reorder,
  // divider, camera and root-size changes deterministic.
  for (const id of roots) {
    const index = hashId(id) % PALETTE.length;
    if (counts[index] === 0) {
      assigned.set(id, { index, variant: 0 });
      counts[index] = 1;
    } else {
      collisions.push(id);
    }
  }
  for (const id of collisions) {
    const preferred = hashId(id) % PALETTE.length;
    // 5 and 12 are coprime; the probe visits every palette slot.
    let best = preferred;
    for (let step = 1; step < PALETTE.length; step++) {
      const index = (preferred + 5 * step) % PALETTE.length;
      if (counts[index]! < counts[best]!) best = index;
    }
    const variant = counts[best]!;
    assigned.set(id, { index: best, variant });
    counts[best] = variant + 1;
  }
  return assigned;
}

type RGB = [number, number, number];
function rgb(value: string): RGB {
  return [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16)) as RGB;
}
function hex(channels: RGB): string {
  return '#' + channels.map((n) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, '0')).join('');
}
function luminance(color: RGB): number {
  const [r, g, b] = color.map((n) => n / 255).map((n) => n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
function mix(a: RGB, b: RGB, fraction: number): RGB {
  return a.map((n, i) => n * (1 - fraction) + b[i]! * fraction) as RGB;
}

function buildVariant(base: string, variant: number, seed: number, taken: ReadonlySet<string>): string {
  // For unusually large projects the base palette is exhausted. Generate
  // restrained additional shades without claiming that arbitrary numbers of
  // folders can have perceptually unique hues. Keep the same contrast band.
  const color = rgb(base);
  for (let i = 0; i < 128; i++) {
    const salt = hashId(seed + ':' + variant + ':' + i);
    let next: RGB = [
      color[0] + ((salt & 63) - 31),
      color[1] + (((salt >>> 7) & 63) - 31),
      color[2] + (((salt >>> 14) & 63) - 31),
    ].map((n) => Math.min(255, Math.max(0, n))) as RGB;
    const lum = luminance(next);
    if (lum > 0.29 || lum < 0.16) next = mix(next, [125, 125, 125], 0.65);
    const result = hex(next);
    if (!taken.has(result) && luminance(rgb(result)) >= 0.14 && luminance(rgb(result)) <= 0.30) return result;
  }
  // Finite perceptual space: even in the extreme case retain the root marker,
  // root ID and folder title as non-color cues rather than inventing a new state.
  return base;
}

function families(roots: readonly string[]): Map<string, Family> {
  const result = new Map<string, Family>();
  const allocated = allocate(roots);
  const usedAccents = new Set(PALETTE.map((p) => p.accent as string));
  for (const id of roots) {
    const slot = allocated.get(id)!;
    const base = PALETTE[slot.index]!;
    const accent = slot.variant === 0 ? base.accent : buildVariant(base.accent, slot.variant, hashId(id), usedAccents);
    usedAccents.add(accent);
    result.set(id, {
      family: slot.variant === 0 ? base.family : base.family + '-' + (slot.variant + 1),
      accent,
    });
  }
  return result;
}

function rootId(frame: ColorFrame, byId: ReadonlyMap<string, ColorFrame>): string {
  let current = frame;
  const seen = new Set<string>([frame.pane.id]);
  while (current.parentId) {
    const parent = byId.get(current.parentId);
    if (!parent) break;
    // Valid workbench frames cannot cycle; keep this helper safe for incomplete
    // diagnostic frame arrays without making the result input-order dependent.
    if (seen.has(parent.pane.id)) return [...seen].sort(order)[0]!;
    seen.add(parent.pane.id);
    current = parent;
  }
  return current.pane.id;
}

function appearance(root: string, family: Family, depth: number): WorkbenchFolderColor {
  const level = Number.isFinite(depth) ? Math.max(0, Math.trunc(depth)) : 0;
  const headerTint = level === 0 ? 24 : level === 1 ? 16 : 10;
  const borderTint = level === 0 ? 84 : level === 1 ? 68 : 54;
  return {
    rootId: root,
    family: family.family,
    depth: level,
    depthLabel: level === 0 ? '一级分区' : level + ' 层子目录',
    accent: family.accent,
    header: `color-mix(in srgb, var(--card), ${family.accent} ${headerTint}%)`,
    border: `color-mix(in srgb, var(--border), ${family.accent} ${borderTint}%)`,
  };
}

/**
 * Stateless, deterministic assignment for one project's current root ID set.
 * Swapping, resizing, changing the ordering and reopening an identical layout
 * cannot change colors. Adding/removing a top-level root may resolve a palette
 * collision differently; the non-conflicting preferred buckets remain stable.
 * A child edit never changes the root set or the existing families.
 */
export function buildFolderColorMap(frames: readonly ColorFrame[]): ReadonlyMap<string, WorkbenchFolderColor> {
  const byId = new Map(frames.map((frame) => [frame.pane.id, frame]));
  const rootById = new Map(frames.map((frame) => [frame.pane.id, rootId(frame, byId)]));
  const roots = [...new Set(rootById.values())].sort(order);
  const assigned = families(roots);
  return new Map(frames.map((frame) => {
    const root = rootById.get(frame.pane.id)!;
    return [frame.pane.id, appearance(root, assigned.get(root)!, frame.depth)];
  }));
}
