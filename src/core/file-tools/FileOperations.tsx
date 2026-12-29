import { CheckIcon, XIcon } from '@shared/icons';
import { selectExtension } from '../services/filePreferences';
import { getFileStem } from '../file-browser/logic/format';
import { useContext, type ReactNode } from 'react';
import type { FrontendKernel } from '../kernel/kernel';
import { Operations, useOperations } from './useFileOperations';
import { ShelfDrawer } from './ShelfDrawer';
import './file-menu.css';

type ScopeProps = { kernel: FrontendKernel; children: ReactNode; showFloatingShelfTrigger?: boolean };
function FileOperationsHost({ kernel, children, showFloatingShelfTrigger = true }: ScopeProps) {
  const { actions, transferPanel, dialog, setDialog, submit } = useOperations(kernel);
  const title = dialog?.item
    ? '重命名磁盘项目'
    : dialog?.kind === 'file'
      ? '新建文件'
      : '新建文件夹';
  const nameDialog = dialog && (
    <div className="fl-bw-modal-backdrop" onClick={() => setDialog(null)}>
      <form
        className="fl-bw-modal"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Escape') setDialog(null);
        }}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <h3>{title}</h3>
        <small>{dialog.parentPath}</small>
        <input
          autoFocus
          type="text"
          aria-label="名称"
          placeholder={dialog.item ? '输入新名称' : '输入文件夹名称…'}
          value={dialog.name}
          onFocus={(e) => {
            const end =
              (dialog.item || dialog.kind === 'file') && !selectExtension.value
                ? getFileStem(dialog.name, dialog.item ? dialog.item.isDir : false).length
                : dialog.name.length;
            e.target.setSelectionRange(0, end);
          }}
          onChange={(e) => setDialog({ ...dialog, name: e.target.value })}
        />
        <div className="fl-bw-modal-actions">
          <button type="button" onClick={() => setDialog(null)}>
            <XIcon size={14} aria-hidden="true" /> 取消
          </button>
          <button type="submit" className="is-primary" disabled={!dialog.name.trim()}>
            <CheckIcon size={14} aria-hidden="true" /> {dialog.item ? '重命名' : '创建'}
          </button>
        </div>
      </form>
    </div>
  );

  return (
    <Operations.Provider value={actions}>
      {children}
      {transferPanel}
      {nameDialog}
      <ShelfDrawer kernel={kernel} showFloatingTrigger={showFloatingShelfTrigger} />
    </Operations.Provider>
  );
}

// The app owns one clipboard, transfer queue and refresh revision across both views.
// Standalone workspace mounts can supply the same scope locally.
export function FileOperationsScope(props: ScopeProps) {
  return useContext(Operations) ? props.children : <FileOperationsHost {...props} />;
}
