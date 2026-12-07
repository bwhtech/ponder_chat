import { createContext, useContext, type ReactNode } from "react"

import { useResource, type Resource } from "@/hooks/use-resource"
import { api, type Me, type Overview } from "@/lib/api"

type ConsoleState = {
  overview: Resource<Overview>
  me: Resource<Me>
}

const ConsoleContext = createContext<ConsoleState | null>(null)

/** Loads the data every page shares (overview for the status bar, the signed-in actor). */
export function ConsoleProvider({ children }: { children: ReactNode }) {
  const overview = useResource(api.overview, 15_000)
  const me = useResource(api.me)
  return <ConsoleContext.Provider value={{ overview, me }}>{children}</ConsoleContext.Provider>
}

export function useConsole(): ConsoleState {
  const state = useContext(ConsoleContext)
  if (!state) throw new Error("useConsole must be used inside ConsoleProvider")
  return state
}
