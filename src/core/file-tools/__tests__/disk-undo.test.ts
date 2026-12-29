import { describe, expect, it } from 'vitest';
import { DiskUndoStack } from '../diskUndo';

describe('DiskUndoStack', () => {
  it('pushes and pops LIFO entries up to limit', () => {
    const stack = new DiskUndoStack(2);
    stack.push({ kind: 'rename', label: 'r1', from: 'C:/a.txt', to: 'C:/b.txt' });
    stack.push({ kind: 'createDir', label: 'mkdir', path: 'C:/new' });
    stack.push({ kind: 'move', label: 'mv', changes: [{ from: 'C:/x', to: 'C:/y/x' }] });
    expect(stack.size).toBe(2);
    expect(stack.peek()?.label).toBe('mv');
    expect(stack.pop()?.kind).toBe('move');
    expect(stack.pop()?.kind).toBe('createDir');
    expect(stack.pop()).toBeUndefined();
  });
});
