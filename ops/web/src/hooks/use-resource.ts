import { useCallback, useEffect, useRef, useState } from "react"

export type Resource<T> = {
  data: T | null
  error: Error | null
  loading: boolean
  /** When the last good data arrived (ms since epoch). */
  updatedAt: number | null
  /** Fetches again now; resolves when the new data is in. */
  refresh: () => Promise<void>
  /** Replaces the cached value (for optimistic updates). */
  setData: (data: T) => void
}

/**
 * Loads `fetcher` on mount and every `interval` ms while the tab is visible.
 * `interval` may depend on the current data (poll faster while a job runs).
 * Keeps the last good data across failed refreshes so a blip does not blank
 * the page.
 */
export function useResource<T>(
  fetcher: () => Promise<T>,
  interval?: number | ((data: T | null) => number)
): Resource<T> {
  const [data, setData] = useState<T | null>(null)
  const intervalMs = typeof interval === "function" ? interval(data) : interval
  const [error, setError] = useState<Error | null>(null)
  const [loading, setLoading] = useState(true)
  const [updatedAt, setUpdatedAt] = useState<number | null>(null)
  const fetcherRef = useRef(fetcher)
  const mounted = useRef(true)

  useEffect(() => {
    fetcherRef.current = fetcher
  }, [fetcher])

  const refresh = useCallback(async () => {
    try {
      const next = await fetcherRef.current()
      if (!mounted.current) return
      setData(next)
      setUpdatedAt(Date.now())
      setError(null)
    } catch (caught) {
      if (!mounted.current) return
      setError(caught instanceof Error ? caught : new Error(String(caught)))
    } finally {
      if (mounted.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    mounted.current = true
    void refresh()
    return () => {
      mounted.current = false
    }
  }, [refresh])

  useEffect(() => {
    if (!intervalMs) return undefined
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh()
    }, intervalMs)
    return () => window.clearInterval(timer)
  }, [refresh, intervalMs])

  return { data, error, loading, updatedAt, refresh, setData }
}

/** Re-renders every `intervalMs` so relative times ("5m ago") stay fresh. */
export function useNow(intervalMs = 15_000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs)
    return () => window.clearInterval(timer)
  }, [intervalMs])
  return now
}
