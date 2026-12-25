import { useCallback, useEffect, useRef, useState } from 'react';
import { getHealth, getSystemInfo } from '../api/client';
import type { HealthResponse, SystemInfoResponse } from '../api/types';
import { describeConnectionError } from '../lib/format';

export type ConnectionStatus = 'checking' | 'online' | 'offline';

export interface BackendSnapshot {
  status: ConnectionStatus;
  health: HealthResponse | null;
  system: SystemInfoResponse | null;
  latencyMs: number | null;
  error: string | null;
  lastCheckedAt: Date | null;
  isRefreshing: boolean;
}

export type BackendStatus = BackendSnapshot & { refresh: () => Promise<void> };

const INITIAL_SNAPSHOT: BackendSnapshot = {
  status: 'checking',
  health: null,
  system: null,
  latencyMs: null,
  error: null,
  lastCheckedAt: null,
  isRefreshing: false,
};

const POLL_INTERVAL_MS = 15_000;

/**
 * Tracks backend connectivity by calling the public REST API.
 *
 * Checks once on mount, refreshes every 15 seconds while the window is visible,
 * and re-checks whenever the window regains focus. Stale in-flight responses are
 * discarded via a request sequence number, which keeps React StrictMode safe.
 */
export function useBackendStatus(): BackendStatus {
  const [snapshot, setSnapshot] = useState<BackendSnapshot>(INITIAL_SNAPSHOT);
  const requestSequence = useRef(0);

  const refresh = useCallback(async () => {
    const requestId = ++requestSequence.current;
    setSnapshot((previous) => ({ ...previous, isRefreshing: true }));

    const startedAt = performance.now();
    try {
      const [health, system] = await Promise.all([getHealth(), getSystemInfo()]);
      if (requestId !== requestSequence.current) {
        return;
      }

      setSnapshot({
        status: 'online',
        health,
        system,
        latencyMs: Math.round(performance.now() - startedAt),
        error: null,
        lastCheckedAt: new Date(),
        isRefreshing: false,
      });
    } catch (error) {
      if (requestId !== requestSequence.current) {
        return;
      }

      setSnapshot((previous) => ({
        // Keep the last known health/system payloads for context, but make it
        // explicit that the backend is currently unreachable.
        status: 'offline',
        health: previous.health,
        system: previous.system,
        latencyMs: null,
        error: describeConnectionError(error),
        lastCheckedAt: new Date(),
        isRefreshing: false,
      }));
    }
  }, []);

  useEffect(() => {
    // Kick off the first check on the next tick so the effect itself never
    // triggers a synchronous state update during commit.
    const kickoff = window.setTimeout(() => {
      void refresh();
    }, 0);

    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void refresh();
      }
    }, POLL_INTERVAL_MS);

    const handleFocus = () => {
      void refresh();
    };
    window.addEventListener('focus', handleFocus);

    return () => {
      window.clearTimeout(kickoff);
      window.clearInterval(timer);
      window.removeEventListener('focus', handleFocus);
      // Invalidate in-flight requests so unmounted or re-mounted effects never
      // commit stale state.
      requestSequence.current += 1;
    };
  }, [refresh]);

  return { ...snapshot, refresh };
}
