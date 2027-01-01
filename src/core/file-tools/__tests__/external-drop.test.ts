import { describe, expect, it, vi, afterEach } from 'vitest';
import { resolveExternalDropTarget } from '../externalDrop';

describe('resolveExternalDropTarget', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('routes reference image drops away from the archive import target', () => {
    const archive = document.createElement('div');
    archive.dataset.dropArchive = '';
    const reference = document.createElement('div');
    reference.dataset.dropReferenceImage = '';
    const child = document.createElement('span');
    reference.append(child);
    archive.append(reference);
    document.body.append(archive);
    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      value: () => child,
    });
    expect(resolveExternalDropTarget(1, 1)).toEqual({ kind: 'reference-image', element: reference });
  });

  it('prefers [data-drop-dir] over [data-drop-canvas]', () => {
    const canvas = document.createElement('div');
    canvas.dataset.dropCanvas = 'true';
    const dir = document.createElement('div');
    dir.dataset.dropDir = 'C:/work/assets';
    canvas.append(dir);
    document.body.append(canvas);

    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      value: () => dir,
    });

    const target = resolveExternalDropTarget(10, 10);
    expect(target?.kind).toBe('dir');
    if (target?.kind === 'dir') {
      expect(target.path).toBe('C:/work/assets');
    }
  });

  it('matches [data-drop-fav] with group id or null', () => {
    const fav = document.createElement('div');
    fav.dataset.dropFav = 'grp-1';
    document.body.append(fav);

    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      value: () => fav,
    });

    const target = resolveExternalDropTarget(5, 5);
    expect(target?.kind).toBe('favorite');
    if (target?.kind === 'favorite') {
      expect(target.groupId).toBe('grp-1');
    }
  });

  it('matches [data-drop-canvas] and [data-drop-library]', () => {
    const canvas = document.createElement('div');
    canvas.dataset.dropCanvas = 'true';
    document.body.append(canvas);
    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      value: () => canvas,
    });
    expect(resolveExternalDropTarget(1, 1)?.kind).toBe('canvas');

    const lib = document.createElement('div');
    lib.dataset.dropLibrary = 'true';
    document.body.append(lib);
    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      value: () => lib,
    });
    expect(resolveExternalDropTarget(1, 1)?.kind).toBe('library');
  });
});
