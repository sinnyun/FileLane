import { beforeEach, describe, expect, it } from 'vitest';
import { addToShelf, clearShelf, getShelfItems, removeFromShelf } from '../shelf';

describe('Universal Shelf store', () => {
  beforeEach(() => {
    clearShelf();
  });

  it('deduplicates paths case-insensitively across workspaces', () => {
    addToShelf([
      { path: 'C:\\Work\\a.png', name: 'a.png', isDir: false, source: 'browse' },
      { path: 'c:/work/a.png', name: 'a.png', isDir: false, source: 'library' },
      { path: 'C:/Work/b.pdf', name: 'b.pdf', isDir: false, source: 'project' },
    ]);
    expect(getShelfItems()).toHaveLength(2);
    removeFromShelf('c:\\work\\a.png');
    expect(getShelfItems()).toHaveLength(1);
    expect(getShelfItems()[0]?.name).toBe('b.pdf');
    clearShelf();
    expect(getShelfItems()).toHaveLength(0);
  });
});
