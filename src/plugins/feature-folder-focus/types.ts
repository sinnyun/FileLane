import type { IndexedEntrySummary } from '@shared/domain';
import type { FolderPaneProps } from '@shared/folderPane';

export interface WorkingPaneProps extends FolderPaneProps {
  workingFiles: readonly IndexedEntrySummary[];
  workingOpen: boolean;
}
