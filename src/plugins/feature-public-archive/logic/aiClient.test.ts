import { describe, expect, it } from 'vitest';
import type { AssetAiProgressPayload, AssetAiStatusSnapshot } from '@shared/protocol';
import { applyAiProgress, DEFAULT_AI_CONFIG, isRemoteAiEndpoint } from './aiClient';

describe('asset AI configuration', () => {
  it('defaults to search only with automatic indexing disabled', () => {
    expect(DEFAULT_AI_CONFIG).toMatchObject({
      organizeMode: 'search',
      allowNewTags: false,
      autoIndex: false,
      imageEndpoint: '',
      imageModel: '',
      resourceMode: 'balanced',
      deepFavorites: false,
      ocrDetail: false,
    });
  });

  it('warns for remote HTTPS services and permits loopback endpoints', () => {
    expect(isRemoteAiEndpoint('https://example.com/v1')).toBe(true);
    expect(isRemoteAiEndpoint('http://192.168.1.2/v1')).toBe(true);
    expect(isRemoteAiEndpoint('http://localhost:1234/v1')).toBe(false);
    expect(isRemoteAiEndpoint('http://127.0.0.1:1234/v1')).toBe(false);
    expect(isRemoteAiEndpoint('http://[::1]:1234/v1')).toBe(false);
    expect(isRemoteAiEndpoint('')).toBe(false);
    expect(isRemoteAiEndpoint('invalid')).toBe(false);
  });

  it('retains counts when applying terminal progress', () => {
    const status = {
      counts: { totalEntries: 4 },
      recentRuns: [],
      running: true,
    } as unknown as AssetAiStatusSnapshot;
    const progress: AssetAiProgressPayload = {
      vaultId: 'vault',
      runId: 'run',
      mode: 'image',
      phase: 'error',
      processed: 2,
      total: 4,
      succeeded: 1,
      failed: 1,
      skipped: 0,
      message: '模型不可用',
    };
    expect(applyAiProgress(status, progress)).toMatchObject({
      vaultId: 'vault',
      runId: 'run',
      running: false,
      paused: false,
      message: '模型不可用',
      counts: { totalEntries: 4 },
      processed: 2,
    });
  });
});
