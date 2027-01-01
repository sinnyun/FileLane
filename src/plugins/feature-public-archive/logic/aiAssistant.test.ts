import { describe, expect, it } from 'vitest';
import type { AssetAiCounts, AssetAiProbeResponse } from '@shared/protocol';
import { DEFAULT_AI_CONFIG as cfg } from './aiClient';
import {
  canRunStage,
  displayStageEntry,
  coverage,
  hasAiModel,
  isLoopbackService,
  modelRecommendation,
} from './aiAssistant';
const caps: AssetAiProbeResponse = {
  lmstudioInstalled: true,
  serverReachable: true,
  models: ['A', 'B', 'C', 'unknown-vision'],
  visionCandidates: ['missing', 'A'],
  embeddingCandidates: ['B'],
  imageEmbeddingCandidates: ['C'],
};
const counts: AssetAiCounts = {
  totalEntries: 10,
  l1Ready: 6,
  l2Ready: 4,
  unindexed: 3,
  embeddingReady: 9,
  imageReady: 4,
  failed: 0,
};
import { keepServiceKey, validModelService } from './aiAssistant';

describe('asset AI assistant', () => {
  it('clears old secrets across hosts, protocol and ports; invalid endpoints never start detection', () => {
    expect(keepServiceKey('https://a.test/v1', 'https://a.test/v2', 'secret')).toBe('secret');
    for (const next of [
      'http://a.test/v1',
      'https://b.test/v1',
      'https://a.test:8000',
      'https://u@a.test/v1',
      '',
    ])
      expect(keepServiceKey('https://a.test/v1', next, 'secret')).toBe('');
    for (const next of ['', 'file:///D:/models', 'https://user:p@a.test', 'http://a.test'])
      expect(validModelService(next)).toBe(false);
    expect(validModelService('http://127.0.0.1:1234/v1')).toBe(true);
  });
  it('only sends the wizard probe to credential-free loopback origins', () => {
    for (const x of ['http://localhost:1234/v1', 'https://[::1]/v1', 'http://127.0.0.1:9000'])
      expect(isLoopbackService(x)).toBe(true);
    for (const x of [
      'https://example.org',
      'https://localhost.evil.invalid',
      'http://secret@localhost:1234',
      'file://localhost/v1',
      '',
      'invalid',
    ])
      expect(isLoopbackService(x)).toBe(false);
  });
  it('accepts only server-reported candidates that exist in its reachable catalogue', () => {
    expect(modelRecommendation(caps)).toEqual({ vision: 'A', text: 'B', image: 'C' });
    expect(modelRecommendation({ ...caps, serverReachable: false })).toEqual({
      vision: '',
      text: '',
      image: '',
    });
    expect(
      modelRecommendation({
        ...caps,
        visionCandidates: [],
        embeddingCandidates: [],
        imageEmbeddingCandidates: undefined,
      }),
    ).toEqual({ vision: '', text: '', image: '' });
  });
  it('does not enable incompatible stages just because a model is configured', () => {
    const text = { ...cfg, embeddingModel: 'text' };
    expect(hasAiModel(cfg)).toBe(false);
    expect(hasAiModel(text)).toBe(true);
    for (const m of ['light', 'full', 'favorites', 'image', 'ocr'] as const)
      expect(canRunStage(text, m)).toBe(false);
    expect(canRunStage(text, 'reembed')).toBe(true);
    expect(canRunStage(text, 'incremental')).toBe(true);
    expect(canRunStage({ ...cfg, lightVisionModel: 'v' }, 'ocr')).toBe(true);
  });
  it('translates only worker stage prefixes and leaves names with middle dots intact', () => {
    expect(displayStageEntry('l1 · 蓝色 · 活动.png')).toBe('快速识别 · 蓝色 · 活动.png');
    expect(displayStageEntry('原文件.png')).toBe('原文件.png');
    expect(displayStageEntry('new_stage · A')).toBe('new_stage · A');
  });
  it('uses a named capability as denominator rather than adding overlapping stages', () => {
    expect(coverage({ ...cfg, embeddingModel: 'e' }, counts)).toMatchObject({
      label: '语义搜索',
      ready: 9,
      total: 10,
      percent: 90,
    });
    expect(coverage({ ...cfg, fullVisionModel: 'v' }, counts)).toMatchObject({
      label: '内容识别',
      ready: 7,
      percent: 70,
    });
    expect(coverage({ ...cfg, imageModel: 'i', embeddingModel: 'e' }, counts)).toMatchObject({
      label: '以图搜图',
      ready: 4,
      percent: 40,
    });
  });
  it('does not imply readiness for an empty library or a stale count outside bounds', () => {
    expect(coverage(cfg, { ...counts, totalEntries: 0 })).toMatchObject({ ready: 0, percent: 0 });
    expect(coverage({ ...cfg, lightVisionModel: 'v' }, { ...counts, unindexed: 20 }).ready).toBe(0);
  });
});
