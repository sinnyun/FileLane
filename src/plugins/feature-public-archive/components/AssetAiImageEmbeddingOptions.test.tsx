import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_AI_CONFIG } from '../logic/aiClient';
import { AssetAiImageEmbeddingOptions } from './AssetAiImageEmbeddingOptions';

afterEach(cleanup);

it('defaults old providers to data-url and an empty query prefix with no writes', () => {
  const change=vi.fn();
  render(<AssetAiImageEmbeddingOptions config={{...DEFAULT_AI_CONFIG,imageEmbeddingProtocol:undefined,imageQueryPrefix:undefined}} onChange={change} />);
  expect(screen.getByRole('combobox',{name:'图片向量接口格式'})).toHaveValue('data-url');
  expect(screen.getByRole('textbox',{name:'图文检索提示前缀'})).toHaveValue('');
  expect(change).not.toHaveBeenCalled();
});

it('only updates protocol or exact prefix explicitly, preserving trailing spaces', () => {
  const change=vi.fn();
  render(<AssetAiImageEmbeddingOptions config={DEFAULT_AI_CONFIG} onChange={change} />);
  fireEvent.change(screen.getByRole('combobox',{name:'图片向量接口格式'}),{target:{value:'openai-content'}});
  expect(change).toHaveBeenLastCalledWith({imageEmbeddingProtocol:'openai-content'});
  fireEvent.change(screen.getByRole('textbox',{name:'图文检索提示前缀'}),{target:{value:'task: search result | query: '}});
  expect(change).toHaveBeenLastCalledWith({imageQueryPrefix:'task: search result | query: '});
});

it('displays explicit persisted options and respects disabled state', () => {
  render(<AssetAiImageEmbeddingOptions config={{...DEFAULT_AI_CONFIG,imageEmbeddingProtocol:'openai-content',imageQueryPrefix:'query: '}} onChange={vi.fn()} disabled />);
  expect(screen.getByRole('combobox',{name:'图片向量接口格式'})).toHaveValue('openai-content');
  expect(screen.getByRole('textbox',{name:'图文检索提示前缀'})).toHaveValue('query: ');
  expect(screen.getByRole('combobox',{name:'图片向量接口格式'})).toBeDisabled();
  expect(screen.getByRole('textbox',{name:'图文检索提示前缀'})).toBeDisabled();
});
