import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage } from "./api";

export type Async<T> = { data: T | null; error: string | null; loading: boolean; reload: () => void; setData: (d: T | null) => void };

/** Run an async loader on mount and whenever deps change; ignores stale results. */
export function useAsync<T>(loader: (signal: AbortSignal) => Promise<T>, deps: unknown[]): Async<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;
  useEffect(() => {
    const ac = new AbortController();
    setLoading(true);
    setError(null);
    loaderRef.current(ac.signal)
      .then((d) => { if (!ac.signal.aborted) { setData(d); setLoading(false); } })
      .catch((e) => { if (!ac.signal.aborted) { setError(errorMessage(e)); setLoading(false); } });
    return () => ac.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data, error, loading, reload, setData };
}

export function useEscape(fn: () => void, active = true) {
  useEffect(() => {
    if (!active) return;
    const on = (e: KeyboardEvent) => { if (e.key === "Escape") fn(); };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [fn, active]);
}
