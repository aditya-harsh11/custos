import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "../api/client";

interface ApiState<T> {
  data: T | null;
  /** A message a person can read, or null. */
  error: string | null;
  /** True only while there is nothing to show yet (first load, or after Try again). */
  loading: boolean;
  /** Load again (the "Try again" button, or after a change). */
  reload: () => void;
}

interface Options<T> {
  /** Keep refreshing, every `pollMs`, for as long as this returns true for the latest data. */
  pollWhile?: (data: T) => boolean;
  pollMs?: number;
}

/**
 * Load data once, and again whenever `load` changes or `reload` is called.
 * `load` must be stable (wrap it in useCallback with the ids it needs), or it
 * would load again on every render.
 *
 * With `pollWhile`, refreshes happen quietly: the last good data stays on
 * screen, and a failed refresh shows a message and tries again at the next tick.
 */
export function useApi<T>(load: () => Promise<T>, options: Options<T> = {}): ApiState<T> {
  const { pollWhile, pollMs = 3000 } = options;
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);

  // Refs so the effect below does not restart when these change identity.
  const latest = useRef<T | null>(null);
  const pollWhileRef = useRef(pollWhile);
  pollWhileRef.current = pollWhile;
  const quiet = useRef(false);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const isQuietRefresh = quiet.current;
    quiet.current = false;
    if (!isQuietRefresh) {
      setLoading(true);
      setError(null);
    }

    function scheduleNext() {
      const keepGoing = latest.current !== null && pollWhileRef.current?.(latest.current);
      if (cancelled || !keepGoing) return;
      timer = setTimeout(() => {
        quiet.current = true;
        setAttempt((n) => n + 1);
      }, pollMs);
    }

    load()
      .then((result) => {
        if (cancelled) return;
        latest.current = result;
        setData(result);
        setError(null);
        setLoading(false);
        scheduleNext();
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setError(e instanceof ApiError ? e.message : "Something went wrong. Please try again.");
        setLoading(false);
        scheduleNext();
      });

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [load, attempt, pollMs]);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  return { data, error, loading, reload };
}
