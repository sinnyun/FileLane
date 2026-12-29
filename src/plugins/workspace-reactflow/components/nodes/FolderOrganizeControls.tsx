import { ArrowDownIcon, ArrowUpIcon, LayersIcon, ChevronDownIcon, ChevronUpIcon } from '@shared/icons';
import {
  FOLDER_GROUP_LABELS,
  FOLDER_GROUP_OPTIONS,
  FOLDER_SORT_LABELS,
  FOLDER_SORT_OPTIONS,
  type FolderGroupBy,
  type FolderSortDir,
  type FolderSortField,
} from '../../logic/folderOrganization';
import './FolderOrganizeControls.css';

export interface FolderOrganizeControlsProps {
  id: string;
  title: string;
  groupBy: FolderGroupBy;
  sortBy: FolderSortField;
  sortDir: FolderSortDir;
  hasCollapsedGroups: boolean;
  canToggleAllGroups: boolean;
  loadingFolders?: boolean;
  disabled?: boolean;
  onGroupByChange: (groupBy: FolderGroupBy) => void;
  onSortByChange: (sortBy: FolderSortField) => void;
  onSortDirChange: (sortDir: FolderSortDir) => void;
  onToggleAllGroups: () => void;
}

const stopPropagation = (event: { stopPropagation: () => void }) => {
  event.stopPropagation();
};

export function FolderOrganizeControls({
  id,
  title,
  groupBy,
  sortBy,
  sortDir,
  hasCollapsedGroups,
  canToggleAllGroups,
  loadingFolders = false,
  disabled = false,
  onGroupByChange,
  onSortByChange,
  onSortDirChange,
  onToggleAllGroups,
}: FolderOrganizeControlsProps) {
  const isGrouped = groupBy !== 'none';

  return (
    <div
      className="fl-folder-organize nodrag nopan"
      data-folder-organize={id}
      onPointerDown={stopPropagation}
      onMouseDown={stopPropagation}
      onClick={stopPropagation}
      onDoubleClick={stopPropagation}
      onKeyDown={stopPropagation}
    >
      <label className="fl-rf-icon-field"><LayersIcon size={11} aria-hidden="true" /><select
        className="fl-folder-organize-select"
        aria-label="分组"
        title={`${title} 分组方式`}
        data-folder-group-by={id}
        value={groupBy}
        disabled={disabled}
        onChange={(event) => onGroupByChange(event.target.value as FolderGroupBy)}
      >
        {FOLDER_GROUP_OPTIONS.map((option) => (
          <option key={option} value={option}>
            {FOLDER_GROUP_LABELS[option]}
          </option>
        ))}
      </select></label>

      {isGrouped && canToggleAllGroups ? (
        <button
          type="button"
          className="fl-folder-organize-btn"
          data-folder-toggle-groups={id}
          title={hasCollapsedGroups ? '展开全部分组' : '折叠全部分组'}
          disabled={disabled}
          onClick={onToggleAllGroups}
        >
          {hasCollapsedGroups ? <ChevronDownIcon size={11} aria-hidden="true" />: <ChevronUpIcon size={11} aria-hidden="true" />}{hasCollapsedGroups ? '展开全部' : '折叠全部'}
        </button>
      ) : null}

      <label className="fl-rf-icon-field"><ArrowDownIcon size={11} aria-hidden="true" /><select
        className="fl-folder-organize-select fl-folder-organize-select--sort"
        aria-label="排序"
        title={`${title} 排序方式`}
        data-folder-sort-by={id}
        value={sortBy}
        disabled={disabled}
        onChange={(event) => onSortByChange(event.target.value as FolderSortField)}
      >
        {FOLDER_SORT_OPTIONS.map((option) => (
          <option key={option} value={option}>
            {FOLDER_SORT_LABELS[option]}
          </option>
        ))}
      </select></label>

      <button
        type="button"
        className="fl-folder-organize-btn fl-folder-organize-dir"
        data-folder-sort-dir={id}
        aria-label={sortDir === 'asc' ? '升序' : '降序'}
        title={sortDir === 'asc' ? '当前升序，点击切换降序' : '当前降序，点击切换升序'}
        disabled={disabled}
        onClick={() => onSortDirChange(sortDir === 'asc' ? 'desc' : 'asc')}
      >
        {sortDir === 'asc' ? <ArrowUpIcon size={14} /> : <ArrowDownIcon size={14} />}
      </button>

      {loadingFolders && groupBy === 'folder' ? (
        <span className="fl-folder-organize-status" role="status">
          读取中…
        </span>
      ) : null}
    </div>
  );
}
