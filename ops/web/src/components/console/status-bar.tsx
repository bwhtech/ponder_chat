import { HugeiconsIcon } from "@hugeicons/react"

import { LiveDot } from "@/components/console/status"
import { ThemeToggle } from "@/components/console/theme-toggle"
import { Badge } from "@/components/ui/badge"
import { Separator } from "@/components/ui/separator"
import { SidebarTrigger } from "@/components/ui/sidebar"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useConsole } from "@/hooks/use-console"
import { useNow } from "@/hooks/use-resource"
import { activeRepliesLabel, ageSeconds, formatAge } from "@/lib/format"
import { AlertCircleIcon } from "@/lib/icons"
import { navigate } from "@/lib/router"

/** The top bar on every page: instance, live version, active replies, last backup. */
export function StatusBar({ title }: { title: string }) {
  const { overview } = useConsole()
  const now = useNow()
  const data = overview.data
  const failing = (data?.checks ?? []).filter((check) => check.status === "failing").length
  const backupAge = ageSeconds(data?.latestBackup?.finishedAt ?? data?.latestBackup?.startedAt, now)
  const backupStale = backupAge === null || backupAge > 26 * 3600

  return (
    <header className="sticky top-0 z-10 flex h-12 shrink-0 items-center gap-2 border-b bg-background/95 px-3 backdrop-blur supports-backdrop-filter:bg-background/80">
      <SidebarTrigger />
      <Separator orientation="vertical" className="mx-1 h-4" />
      <span className="hidden truncate text-sm font-medium sm:inline">{title}</span>
      <div className="ml-auto flex min-w-0 items-center gap-2 overflow-x-auto text-xs">
        {data ? (
          <>
            <span className="hidden items-center gap-1.5 md:flex">
              <LiveDot on={data.ponder.reachable} pulse={(data.ponder.activeRuns ?? 0) > 0} />
              <span className="text-muted-foreground">ponder-chat</span>
              <span className="font-medium">{data.versions.ponderChat || "unknown"}</span>
            </span>
            {data.versions.ponderChatUpdateAvailable ? (
              <Badge
                variant="warning"
                render={<button type="button" onClick={() => navigate("/releases")} />}
                className="cursor-pointer"
              >
                Update {data.versions.ponderChatUpdateAvailable}
              </Badge>
            ) : null}
            {data.ponder.draining ? <Badge variant="warning">Draining</Badge> : null}
            <Badge
              variant={data.ponder.activeRuns === null ? "warning" : data.ponder.activeRuns > 0 ? "secondary" : "outline"}
              className="tabular-nums"
            >
              {activeRepliesLabel(data.ponder.activeRuns)}
            </Badge>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Badge variant={backupStale ? "destructive" : "outline"} className="hidden sm:inline-flex">
                    Backup {formatAge(data.latestBackup?.finishedAt ?? data.latestBackup?.startedAt, now)}
                  </Badge>
                }
              />
              <TooltipContent>Last successful backup</TooltipContent>
            </Tooltip>
            {failing > 0 ? (
              <Badge
                variant="destructive"
                render={<button type="button" onClick={() => navigate("/")} />}
                className="cursor-pointer"
              >
                <HugeiconsIcon icon={AlertCircleIcon} strokeWidth={2} data-icon="inline-start" />
                {failing} failing
              </Badge>
            ) : null}
          </>
        ) : overview.error ? (
          <Badge variant="destructive">API unreachable</Badge>
        ) : null}
      </div>
      <ThemeToggle />
    </header>
  )
}
