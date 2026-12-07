import { useSyncExternalStore } from "react"

/**
 * A tiny pathname router. The Go server falls back to index.html for every
 * non-/api path, so the console can use real URLs (/backups, /logs, ...).
 */
export const ROUTES = ["/", "/backups", "/releases", "/logs", "/instance"] as const
export type Route = (typeof ROUTES)[number]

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

export function navigate(route: Route) {
  if (window.location.pathname === route) return
  window.history.pushState(null, "", route)
  window.scrollTo({ top: 0 })
  emit()
}
