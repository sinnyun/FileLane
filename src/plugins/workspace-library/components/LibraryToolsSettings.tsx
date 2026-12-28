import {useEffect,useState} from 'react';
import type {Context} from 'cordis';
import {useToolsManager} from './ToolsManagerDialog';
export function LibraryToolsSettings({ ctx }: { ctx: Context }) {
  const [status, setStatus] = useState('');
  const { open, dialog } = useToolsManager(ctx, setStatus, true);
  useEffect(() => {
    open();
  }, [open]);
  return (
    <div className="fl-library fl-settings-tools">
      {status && <p role="status">{status}</p>}
      {dialog}
    </div>
  );
}

