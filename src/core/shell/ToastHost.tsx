import { useSyncExternalStore } from 'react';
import CheckIcon from 'kubai-icons-react/line/icons/check';
import InfoIcon from 'kubai-icons-react/line/icons/info';
import TriangleAlertIcon from 'kubai-icons-react/line/icons/triangle-alert';
import XIcon from 'kubai-icons-react/line/icons/x';
import type { FrontendKernel } from '../kernel/kernel';
import type { ToastKind } from '../services/ui.service';

export interface ToastHostProps {
  kernel: FrontendKernel;
}

function ToastIcon({ kind }: { kind: ToastKind }) {
  switch (kind) {
    case 'success':
      return <CheckIcon size={14} />;
    case 'warning':
    case 'error':
      return <TriangleAlertIcon size={14} />;
    default:
      return <InfoIcon size={14} />;
  }
}

export function ToastHost({ kernel }: ToastHostProps) {
  const uiSnapshot = useSyncExternalStore(
    (listener) => kernel.ui.subscribe(listener),
    () => kernel.ui.getSnapshot(),
  );

  if (uiSnapshot.toasts.length === 0) {
    return null;
  }

  return (
    <div className="fl-toast-stack" role="status" aria-live="polite" aria-label="通知">
      {uiSnapshot.toasts.map((toast, index) => (
        <div
          key={toast.id}
          className={`fl-toast fl-toast--${toast.kind}`}
          style={{ ['--toast-index' as string]: index }}
        >
          <span className="fl-toast-icon" aria-hidden="true">
            <ToastIcon kind={toast.kind} />
          </span>
          <span className="fl-toast-msg">{toast.message}</span>
          <button
            type="button"
            className="fl-toast-close"
            aria-label="关闭通知"
            onClick={() => kernel.ui.dismissToast(toast.id)}
          >
            <XIcon size={12} />
          </button>
          <span
            className="fl-toast-bar"
            style={{ animationDuration: `${Math.max(400, toast.durationMs)}ms` }}
          />
        </div>
      ))}
    </div>
  );
}
