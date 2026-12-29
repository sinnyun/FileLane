import { preference, toggle } from '@core/services/preference';
import { selectionHighlight } from '@core/services/selectionHighlightPreference';
export { selectionHighlight };
import {
  getInteractionProfile,
  INTERACTION_PROFILES,
  PROFILE_STORAGE_KEY,
  type InteractionProfileId,
} from './logic/profile';
import { getCanvasProfileService } from './logic/services';
import type { Context } from 'cordis';

export const profile = preference<InteractionProfileId>(
  PROFILE_STORAGE_KEY,
  'spatial',
  (raw) => getInteractionProfile(raw).id,
);
export const routing = toggle(
  'filelane.canvas.routing',
  '智能布线',
  getInteractionProfile(profile.value).smartRoutingDefault,
);
export const hybridOverview = toggle('filelane.canvas.hybridOverview', '大画布混合渲染加速', true);
export const edges = toggle('filelane.canvas.edges', '显示连线', true);
export function selectProfile(ctx: Context, id: InteractionProfileId) {
  const next = getInteractionProfile(id);
  profile.change(id);
  getCanvasProfileService(ctx)?.setProfileId(id);
  routing.change(next.smartRoutingDefault);
  edges.change(next.showEdgesDefault);
  ctx.canvasState.setDefaultRelationKind(next.defaultRelationKind);
}
export function canvasSettings(ctx: Context) {
  return {
    title: '项目画布',
    order: 30,
    fields: [
      {
        type: 'select' as const,
        label: '交互预设',
        options: INTERACTION_PROFILES,
        get value() {
          return profile.value;
        },
        subscribe: profile.subscribe,
        change: (id: string) => selectProfile(ctx, getInteractionProfile(id).id),
      },
      hybridOverview,
      selectionHighlight,
      edges,
      routing,
    ],
  };
}
