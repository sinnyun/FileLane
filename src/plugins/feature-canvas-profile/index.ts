import type { Context } from 'cordis';
import type { FrontendPluginDefinition } from '@core/kernel/types';
import type { CanvasRelation } from '@shared/domain';
import { CanvasProfileOverlay } from './components/CanvasProfileOverlay';
import {
  INTERACTION_PROFILES,
  buildWireDroppedItem,
  getInteractionProfile,
  getWireDropCandidates,
  loadSavedProfileId,
  saveProfileId,
  type InteractionProfileId,
  type WireDropCandidate,
} from './logic/profile';
import { featureCanvasProfileManifest } from './manifest';
import type { CanvasProfileApi, PendingWireDrop } from './types';

function createCanvasProfileApi(ctx: Context): {
  api: CanvasProfileApi;
  dispose: () => void;
} {
  let profileId: InteractionProfileId = loadSavedProfileId();
  let pendingWireDrop: PendingWireDrop | null = null;
  const listeners = new Set<() => void>();

  const notify = (): void => {
    for (const listener of listeners) {
      listener();
    }
  };

  const api: CanvasProfileApi = {
    getProfileId: () => profileId,
    getActiveProfile: () => getInteractionProfile(profileId),
    setProfileId: (nextId) => {
      if (profileId === nextId) {
        return;
      }
      profileId = nextId;
      saveProfileId(nextId);
      notify();
    },
    listProfiles: () => INTERACTION_PROFILES,
    getWireDropCandidates: (id) => getWireDropCandidates(getInteractionProfile(id ?? profileId)),
    buildWireDroppedItem: (candidate, flowPos, zIndex = 10) => {
      const folderApi = (
        ctx as unknown as {
          get?: (name: string) => { getDirectorySizeForCount?: (count: number) => { width: number; height: number } } | undefined;
        }
      ).get?.('folderContainer');
      const item = buildWireDroppedItem(candidate, flowPos, zIndex);
      if (candidate.kind === 'folder' && folderApi?.getDirectorySizeForCount) {
        return { ...item, size: folderApi.getDirectorySizeForCount(0) };
      }
      return item;
    },
    getPendingWireDrop: () => pendingWireDrop,
    openWireDrop: (pending) => {
      pendingWireDrop = pending;
      notify();
    },
    closeWireDrop: () => {
      if (!pendingWireDrop) {
        return;
      }
      pendingWireDrop = null;
      notify();
    },
    selectWireDropCandidate: (candidate: WireDropCandidate) => {
      const pending = pendingWireDrop;
      if (!pending) {
        return;
      }
      pendingWireDrop = null;
      notify();

      const profile = getInteractionProfile(profileId);
      const now = Date.now();
      const snap = ctx.canvasState.getState();
      const newItem = api.buildWireDroppedItem(candidate, pending.flowPos, snap.items.size + 1);
      const newId = newItem.id;
      const isSource = pending.handleType === 'source';
      const rel: CanvasRelation = {
        id: `rel-drop-${now}-${Math.floor(Math.random() * 1000)}`,
        sourceId: isSource ? pending.sourceNodeId : newId,
        targetId: isSource ? newId : pending.sourceNodeId,
        kind: profile.defaultRelationKind,
        label: null,
        sourceHandle: isSource ? pending.sourceHandle : null,
        targetHandle: isSource ? null : pending.sourceHandle,
      };
      const nextRelations = new Map(snap.relations);
      nextRelations.set(rel.id, rel);
      ctx.canvasState.commitGraph({ upserts: [newItem], relations: nextRelations });
      ctx.canvasState.setSelection([newId], false);
      ctx.ui.pushToast(`已新建「${newItem.title}」并建立连线`, 'success', 1800);
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };

  return {
    api,
    dispose: () => {
      listeners.clear();
      pendingWireDrop = null;
    },
  };
}

export const featureCanvasProfilePlugin: FrontendPluginDefinition = {
  inject: ['canvasState', 'ui'],
  manifest: featureCanvasProfileManifest,
  apply(ctx) {
    ctx.effect(() => {
      const { api, dispose } = createCanvasProfileApi(ctx);
      ctx.set('canvasProfile', api);

      const disposeOverlay = ctx.ui.registerCanvasOverlay({
        id: `${featureCanvasProfileManifest.id}-wire-drop`,
        order: 60,
        component: CanvasProfileOverlay,
      });

      return () => {
        disposeOverlay();
        dispose();
      };
    });
  },
};

export { featureCanvasProfileManifest } from './manifest';
export {
  INTERACTION_PROFILES,
  PROFILE_STORAGE_KEY,
  buildWireDroppedItem,
  getInteractionProfile,
  getWireDropCandidates,
  loadSavedProfileId,
  saveProfileId,
} from './logic/profile';
export { CanvasProfileOverlay } from './components/CanvasProfileOverlay';
export { WireDropPopup } from './components/WireDropPopup';
export type {
  CanvasProfileApi,
  InteractionProfile,
  InteractionProfileId,
  PendingWireDrop,
  WireDropCandidate,
} from './types';

export default featureCanvasProfilePlugin;
