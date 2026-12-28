import { expect, it, vi } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import { syncDisk } from '@core/file-tools/sync';
import {
  featureProjectIntelligencePlugin,
  type ProjectIntelligenceApi,
} from '@plugins/feature-project-intelligence';
import type { IntelligenceSnapshot } from '@shared/domain';

it('T14 preserves renamed identities through undo and redo of canvas edits', async () => {
  const kernel = new FrontendKernel();
  await kernel.boot({ loadConfig: false });
  try {
    kernel.state.setWorkspaceMeta('fixture', 'C:/fixture');
    kernel.state.setObjectGraph({
      paths: { a: 'C:/fixture/old.psd', b: 'C:/fixture/art.png' },
      identities: { a: 'file-a', b: 'file-b' },
      links: [{ from: 'a', to: 'b', type: 'uses' }],
    });
    const original = kernel.state.getState().objectGraph!;
    kernel.state.setObjectGraph({
      ...original,
      links: [...original.links, { from: 'a', to: 'b', type: 'spec' }],
    });
    syncDisk(kernel.state, [{ from: 'C:/fixture/old.psd', to: 'C:/fixture/new.psd' }]);
    expect(kernel.state.getState().objectGraph?.paths.a).toBe('C:/fixture/new.psd');
    expect(kernel.state.undo()).toBe(true);
    expect(kernel.state.getState().objectGraph?.paths.a).toBe('C:/fixture/new.psd');
    expect(kernel.state.getState().objectGraph?.identities?.a).toBe('file-a');
    expect(kernel.state.getState().objectGraph?.links).toHaveLength(1);
    expect(kernel.state.redo()).toBe(true);
    expect(kernel.state.getState().objectGraph?.paths.a).toBe('C:/fixture/new.psd');
    expect(kernel.state.getState().objectGraph?.links).toHaveLength(2);
  } finally {
    kernel.dispose();
  }
});

it('T12 removes only the selected material membership and undo restores it', async () => {
  const kernel = new FrontendKernel();
  kernel.registerPlugin(featureProjectIntelligencePlugin);
  await kernel.boot({ loadConfig: false });
  try {
    const api = kernel.ctx.get('projectIntelligence') as ProjectIntelligenceApi;
    const snapshot = {
      rootPath: 'C:/fixture',
      files: [
        { relPath: 'both.psd', materials: ['front', 'back'], isNoise: false, isBackup: false },
      ],
    } as IntelligenceSnapshot;
    kernel.state.setWorkspaceMeta('fixture', snapshot.rootPath);
    api.setSnapshot(snapshot);
    vi.spyOn(kernel.bridge, 'invoke').mockResolvedValue(snapshot);
    await api.appendMaterial('both.psd', 'extra');
    await api.removeMaterialMembership('both.psd', 'extra');
    expect(api.getConfig().overrides.fileMaterials['both.psd']).toEqual(['front', 'back']);
    expect(kernel.state.undo()).toBe(true);
    expect(api.getConfig().overrides.fileMaterials['both.psd']).toEqual(['front', 'back', 'extra']);
  } finally {
    kernel.dispose();
  }
});

it('T08 reloads saved manual decisions and material membership in a fresh kernel', async () => {
  const first = new FrontendKernel();
  first.registerPlugin(featureProjectIntelligencePlugin);
  await first.boot({ loadConfig: false });
  const snapshot = {
    rootPath: 'C:/fixture',
    files: [{ relPath: 'both.psd', materials: ['front'], isNoise: false, isBackup: false }],
  } as IntelligenceSnapshot;
  let saved: ReturnType<typeof first.state.toWorkspaceDocument>;
  try {
    const api = first.ctx.get('projectIntelligence') as ProjectIntelligenceApi;
    first.state.setWorkspaceMeta('fixture', snapshot.rootPath);
    api.setSnapshot(snapshot);
    vi.spyOn(first.bridge, 'invoke').mockResolvedValue(snapshot);
    await api.appendMaterial('both.psd', 'back');
    await api.confirmEdge('both.psd', 'output.pdf', 'export');
    saved = JSON.parse(JSON.stringify(first.state.toWorkspaceDocument()));
  } finally {
    first.dispose();
  }
  const second = new FrontendKernel();
  second.registerPlugin(featureProjectIntelligencePlugin);
  await second.boot({ loadConfig: false });
  try {
    second.state.loadWorkspaceDocument(saved);
    const api = second.ctx.get('projectIntelligence') as ProjectIntelligenceApi;
    expect(api.getConfig().overrides.fileMaterials['both.psd']).toEqual(['front', 'back']);
    expect(api.getConfig().overrides.confirmedEdges[0]?.kind).toBe('export');
  } finally {
    second.dispose();
  }
});
