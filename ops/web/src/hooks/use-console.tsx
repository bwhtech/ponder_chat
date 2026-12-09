import { createContext, useContext, type ReactNode } from "react"

import { useResource, type Resource } from "@/hooks/use-resource"
import { api, type Instance, type Me, type Overview } from "@/lib/api"

type ConsoleState = {
  overview: Resource<Overview>
  me: Resource<Me>
  /** The non-secret config (GET /api/instance). It changes only on a ponder-ops restart. */
  instance: Resource<Instance>
}

const ConsoleContext = createContext<ConsoleState | null>(null)

/**
 * Loads the data every page shares: the overview (status bar, sidebar), the
 * signed-in actor, and the config that tells pages what is set up (ntfy,
 * GitHub repo, offsite backups).
 */
export function ConsoleProvider({ children }: { children: ReactNode }) {
  const overview = useResource(api.overview, 15_000)
  const me = useResource(api.me)
  const instance = useResource(api.instance, 300_000)
  return (
    <ConsoleContext.Provider value={{ overview, me, instance }}>
      {children}
    </ConsoleContext.Provider>
  )
}

export function useConsole(): ConsoleState {
  const state = useContext(ConsoleContext)
  if (!state) throw new Error("useConsole must be used inside ConsoleProvider")
  return state
}
