import { SparklesIcon, LayoutGridIcon, ArrowRightIcon } from '@shared/icons';
import { useCallback, useState, useSyncExternalStore, type ChangeEvent } from 'react';
import type { Context } from 'cordis';
import { getAutoLayoutController } from '../logic/controller';
import {
  AUTO_LAYOUT_ALGORITHMS,
  AUTO_LAYOUT_DIRECTIONS,
  AUTO_LAYOUT_LABELS,
} from '../types';
import type { AutoLayoutAlgorithm, AutoLayoutDirection } from '../types';

export interface AutoLayoutControlsProps {
  ctx: Context;
}

function parseAlgorithm(value: string): AutoLayoutAlgorithm {
  return (AUTO_LAYOUT_ALGORITHMS as readonly string[]).includes(value)
    ? (value as AutoLayoutAlgorithm)
    : 'layered';
}

function parseDirection(value: string): AutoLayoutDirection {
  return (AUTO_LAYOUT_DIRECTIONS as readonly string[]).includes(value)
    ? (value as AutoLayoutDirection)
    : 'LR';
}

/**
 * Toolbar controls for the auto layout engine: algorithm select, direction
 * select, and a Run Layout button. State lives in the per-context controller
 * so the selection survives toolbar re-renders.
 */
export function AutoLayoutControls({ ctx }: AutoLayoutControlsProps) {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const controller = getAutoLayoutController(ctx);
      return controller ? controller.subscribe(onChange) : () => {};
    },
    [ctx],
  );
  const algorithm = useSyncExternalStore(
    subscribe,
    () => getAutoLayoutController(ctx)?.getAlgorithm() ?? 'layered',
    () => 'layered' as AutoLayoutAlgorithm,
  );
  const direction = useSyncExternalStore(
    subscribe,
    () => getAutoLayoutController(ctx)?.getDirection() ?? 'LR',
    () => 'LR' as AutoLayoutDirection,
  );
  const running = useSyncExternalStore(
    subscribe,
    () => getAutoLayoutController(ctx)?.isRunning() ?? false,
    () => false,
  );
  const [error, setError] = useState<string | null>(null);

  const handleAlgorithmChange = (event: ChangeEvent<HTMLSelectElement>): void => {
    getAutoLayoutController(ctx)?.setAlgorithm(parseAlgorithm(event.target.value));
  };

  const handleDirectionChange = (event: ChangeEvent<HTMLSelectElement>): void => {
    getAutoLayoutController(ctx)?.setDirection(parseDirection(event.target.value));
  };

  const handleRun = (): void => {
    const controller = getAutoLayoutController(ctx);
    if (!controller || running) {
      return;
    }
    if (ctx.canvasState.getState().items.size === 0) {
      ctx.ui.pushToast('画布暂无节点，无法执行布局', 'warning', 1800);
      return;
    }
    setError(null);
    void controller
      .runLayout()
      .then(() => {
        ctx.ui.pushToast(`已应用 ${AUTO_LAYOUT_LABELS[algorithm]}`, 'success', 1600);
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : '自动布局失败';
        setError(message);
        ctx.ui.pushToast(message, 'error', 2600);
      });
  };

  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
      }}
    >
      <label className="inline-flex items-center gap-1"><LayoutGridIcon size={13} aria-hidden="true" /><select
        aria-label="自动布局算法"
        className="fl-select"
        value={algorithm}
        onChange={handleAlgorithmChange}
        title="自动布局引擎"
      >
        {AUTO_LAYOUT_ALGORITHMS.map((entry) => (
          <option key={entry} value={entry}>
            {AUTO_LAYOUT_LABELS[entry]}
          </option>
        ))}
      </select></label>
      <label className="inline-flex items-center gap-1"><ArrowRightIcon size={13} aria-hidden="true" /><select
        aria-label="自动布局方向"
        className="fl-select"
        value={direction}
        onChange={handleDirectionChange}
        title="布局方向"
      >
        {AUTO_LAYOUT_DIRECTIONS.map((entry) => (
          <option key={entry} value={entry}>
            {entry}
          </option>
        ))}
      </select></label>
      <button
        type="button"
        className="fl-btn"
        onClick={handleRun}
        disabled={running}
        aria-busy={running}
        title="应用自动布局"
      >
        <SparklesIcon size={14} />
        执行布局
      </button>
      {error && (
        <span role="alert" className="text-[11px] text-destructive">
          {error}
        </span>
      )}
    </span>
  );
}
