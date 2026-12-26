import type { CanvasItem, CanvasItemKind, CanvasRelationKind, Point2D } from '@shared/domain';
import type {
  InteractionProfile,
  InteractionProfileId,
  WireDropCandidate,
} from './logic/profile';

export interface PendingWireDrop {
  sourceNodeId: string;
  sourceHandle: string | null;
  handleType: 'source' | 'target';
  screenPos: Point2D;
  flowPos: Point2D;
  stageRect?: { left: number; top: number; right: number; bottom: number } | null;
}

export interface CanvasProfileApi {
  getProfileId(): InteractionProfileId;
  getActiveProfile(): InteractionProfile;
  setProfileId(id: InteractionProfileId): void;
  listProfiles(): readonly InteractionProfile[];
  getWireDropCandidates(profileId?: InteractionProfileId): WireDropCandidate[];
  buildWireDroppedItem(
    candidate: WireDropCandidate,
    flowPos: Point2D,
    zIndex?: number,
  ): CanvasItem;
  getPendingWireDrop(): PendingWireDrop | null;
  openWireDrop(pending: PendingWireDrop): void;
  closeWireDrop(): void;
  selectWireDropCandidate(candidate: WireDropCandidate): void;
  subscribe(listener: () => void): () => void;
}

export type { InteractionProfile, InteractionProfileId, WireDropCandidate, CanvasItemKind, CanvasRelationKind };
