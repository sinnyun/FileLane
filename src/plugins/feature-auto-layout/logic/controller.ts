import type { Context } from 'cordis';
import type {
  AutoLayoutAlgorithm,
  AutoLayoutContextSnapshot,
  AutoLayoutController,
  AutoLayoutDirection,
  AutoLayoutOptions,
} from '../types';
import { applyAutoLayout } from './layouts';

const controllers = new WeakMap<Context, AutoLayoutController>();

function resolveControllerKey(ctx: Context): Context {
  return ctx.root ?? ctx;
}

export function createAutoLayoutController(ctx: Context): AutoLayoutController {
  let algorithm: AutoLayoutAlgorithm = 'layered';
  let direction: AutoLayoutDirection = 'LR';
  let running = false;
  const listeners = new Set<() => void>();

  const notify = (): void => {
    for (const listener of listeners) {
      listener();
    }
  };

  const buildOptions = (): AutoLayoutOptions => ({
    algorithm,
    direction,
  });

  const controller: AutoLayoutController = {
    getAlgorithm: () => algorithm,
    setAlgorithm: (next) => {
      if (algorithm === next) {
        return;
      }
      algorithm = next;
      notify();
    },
    getDirection: () => direction,
    setDirection: (next) => {
      if (direction === next) {
        return;
      }
      direction = next;
      notify();
    },
    isRunning: () => running,
    runLayout: async (ids) => {
      if (running) {
        return;
      }
      running = true;
      notify();
      try {
        await applyAutoLayout(ctx, buildOptions(), ids);
      } finally {
        running = false;
        notify();
      }
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };

  controllers.set(resolveControllerKey(ctx), controller);
  return controller;
}

export function getAutoLayoutController(ctx: Context): AutoLayoutController | undefined {
  return controllers.get(resolveControllerKey(ctx));
}

export function getAutoLayoutSnapshot(ctx: Context): AutoLayoutContextSnapshot {
  const controller = getAutoLayoutController(ctx);
  return {
    algorithm: controller?.getAlgorithm() ?? 'layered',
    direction: controller?.getDirection() ?? 'LR',
  };
}

export function disposeAutoLayoutController(ctx: Context): void {
  controllers.delete(resolveControllerKey(ctx));
}
