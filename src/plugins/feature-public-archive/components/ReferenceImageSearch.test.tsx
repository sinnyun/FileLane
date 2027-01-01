import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReferenceImageSearch } from './ReferenceImageSearch';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('reference image search', () => {
  it('keeps the image local until the user starts a search', async () => {
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn().mockResolvedValue({
        width: 1000,
        height: 500,
        close: vi.fn(),
      }),
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      fillRect: vi.fn(),
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(
      'data:image/jpeg;base64,abc',
    );
    const onSearch = vi.fn();
    render(<ReferenceImageSearch onSearch={onSearch} toAssetUrl={(p) => p} />);
    fireEvent.click(screen.getByRole('button', { name: '以图搜索' }));
    await act(async () => {
      fireEvent.change(screen.getByLabelText('选择或拖入参考图片'), {
        target: { files: [new File(['image'], 'test.png', { type: 'image/png' })] },
      });
    });
    expect(onSearch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '搜索参考图片' }));
    expect(onSearch).toHaveBeenCalledWith('abc');
  });
});
