import { useCallback, useSyncExternalStore, type MouseEvent } from "react"

/**
 * A tiny pathname router. The Go server falls back to index.html for every
 * non-/api path, so the console can use real URLs (/backups, /logs, ...).
 * Page state that is worth sharing (a tab, a filter, an opened deploy) lives
 * in the query string, so a refresh, Back, or a pasted link restores it.
 */
export const ROUTES = [
  "/",
  "/backups",
  "/releases",
  "/logs",
  "/instance",
] as const
export type Route = (typeof ROUTES)[number]

/** The page titles, word for word as the sidebar shows them. */
export const ROUTE_TITLES: Record<Route, string> = {
  "/": "Overview",
  "/backups": "Backups",
  "/releases": "Releases",
  "/logs": "Logs",
  "/instance": "Instance info",
}

const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  window.addEventListener("popstate", listener)
  return () => {
    listeners.delete(listener)
    window.removeEventListener("popstate", listener)
  }
}

function isRoute(path: string): path is Route {
  return ROUTES.some((route) => route === path)
}

function currentRoute(): Route {
  const path = window.location.pathname.replace(/\/+$/, "") || "/"
  return isRoute(path) ? path : "/"
}

export function useRoute(): Route {
  return useSyncExternalStore(subscribe, currentRoute)
}

/** Goes to an in-app URL ("/logs?unit=caddy"), adding a history entry. */
export function navigate(href: string) {
  const target = new URL(href, window.location.origin)
  const current =
    window.location.pathname + window.location.search + window.location.hash
  const next = target.pathname + target.search + target.hash
  if (current === next) return
  window.history.pushState(null, "", next)
  if (!target.hash) window.scrollTo({ top: 0 })
  emit()
}

/**
 * The click handler for an in-app <a href>: a plain left click navigates in
 * place; a modified click (new tab, new window) is left to the browser.
 */
export function followLink(
  event: MouseEvent<HTMLAnchorElement>,
  href: string
): boolean {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  )
    return false
  event.preventDefault()
  navigate(href)
  return true
}

function readParam(key: string): string | null {
  return new URLSearchParams(window.location.search).get(key)
}

/**
 * Updates query parameters in place (no new history entry). A null, empty or
 * default value removes the parameter, so the URL stays short.
 */
export function setQueryParams(
  values: Record<string, string | null>,
  defaults: Record<string, string> = {}
) {
  const params = new URLSearchParams(window.location.search)
  for (const [key, value] of Object.entries(values)) {
    if (value === null || value === "" || value === defaults[key])
      params.delete(key)
    else params.set(key, value)
  }
  const search = params.toString()
  const next =
    window.location.pathname +
    (search ? `?${search}` : "") +
    window.location.hash
  if (
    next ===
    window.location.pathname + window.location.search + window.location.hash
  )
    return
  window.history.replaceState(window.history.state, "", next)
  emit()
}

export function setQueryParam(
  key: string,
  value: string | null,
  fallback?: string
) {
  setQueryParams(
    { [key]: value },
    fallback === undefined ? {} : { [key]: fallback }
  )
}

/** One query parameter as state: `[value, setValue]`, kept in sync with Back/Forward. */
export function useQueryParam(
  key: string,
  fallback: string
): [string, (value: string | null) => void] {
  const value = useSyncExternalStore(
    subscribe,
    () => readParam(key) ?? fallback
  )
  const set = useCallback(
    (next: string | null) => setQueryParam(key, next, fallback),
    [key, fallback]
  )
  return [value, set]
}

/** A query parameter restricted to known values; anything else reads as the fallback. */
export function useQueryChoice<T extends string>(
  key: string,
  choices: readonly T[],
  fallback: T
): [T, (value: T) => void] {
  const [raw, set] = useQueryParam(key, fallback)
  const value = choices.find((choice) => choice === raw) ?? fallback
  return [value, set]
}
