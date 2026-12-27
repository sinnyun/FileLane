import { useSyncExternalStore } from 'react';
import type { FileStatusLike } from '../../logic/services';
import { useWorkspaceActions } from '../../types/workspaceActions';

export function FileProgress({
  status,
  stage = status?.stage,
}: {
  status?: FileStatusLike;
  stage?: string;
}) {
  const label =
    stage === 'order' ? '下单' : stage === 'production' ? '制作' : stage === 'design' ? '设计' : '';
  const state = status?.needsReview ? '复核' : status?.delivered ? '已发' : '';
  if (!label && !state) return null;
  return (
    <span
      className="fl-file-progress"
      data-stage={stage}
      data-state={state}
      title={[...(status?.materials ?? []), label, state].filter(Boolean).join(' · ')}
    >
      {[label, state].filter(Boolean).join(' · ')}
    </span>
  );
}

export function NodeFileProgress({ path }: { path: string }) {
  const actions = useWorkspaceActions();
  const status = useSyncExternalStore(actions.subscribeIntelligence, () =>
    actions.getFileStatus(path),
  );
  return status ? <FileProgress status={status} /> : null;
}
