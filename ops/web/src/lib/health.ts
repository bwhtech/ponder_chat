import type { Overview, SentinelCheck, ServiceState } from "@/lib/api"

/** Services that may be off on purpose. An inactive optional service reads "Off", not "Stopped". */
export const OPTIONAL_SERVICES = new Set(["jaeger"])

export type Health = {
  failing: SentinelCheck[]
  passing: SentinelCheck[]
  /** The ponder-chat unit is down or its internal API did not answer. */
  offline: boolean
  draining: boolean
  /** A newer Ponder Chat release on GitHub. */
  chatUpdate: string | undefined
  /** A newer ponder-ops (console) release on GitHub. */
  opsUpdate: string | undefined
}

export function serviceNamed(
  data: Overview,
  name: string
): ServiceState | undefined {
  return data.services.find((service) => service.name === name)
}

/** One reading of the overview that the header, sidebar and Overview page share. */
export function healthOf(data: Overview): Health {
  const checks = data.checks ?? []
  const chat = serviceNamed(data, "ponder-chat")
  return {
    failing: checks.filter((check) => check.status === "failing"),
    passing: checks.filter((check) => check.status !== "failing"),
    offline: (chat !== undefined && !chat.active) || !data.ponder.reachable,
    draining: data.ponder.reachable && data.ponder.draining,
    chatUpdate: data.versions.ponderChatUpdateAvailable || undefined,
    opsUpdate: data.versions.ponderOpsUpdateAvailable || undefined,
  }
}
