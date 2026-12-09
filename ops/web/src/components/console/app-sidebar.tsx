import type { MouseEvent } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import type { IconSvgElement } from "@hugeicons/react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from "@/components/ui/sidebar"
import { Skeleton } from "@/components/ui/skeleton"
import { useConsole } from "@/hooks/use-console"
import { plural } from "@/lib/format"
import { healthOf } from "@/lib/health"
import {
  DashboardSquare01Icon,
  DatabaseIcon,
  InformationCircleIcon,
  Logout03Icon,
  Rocket01Icon,
  ScrollIcon,
  ServerStack01Icon,
} from "@/lib/icons"
import { followLink, ROUTE_TITLES, useRoute, type Route } from "@/lib/router"

const NAV: { route: Route; icon: IconSvgElement }[] = [
  { route: "/", icon: DashboardSquare01Icon },
  { route: "/backups", icon: DatabaseIcon },
  { route: "/releases", icon: Rocket01Icon },
  { route: "/logs", icon: ScrollIcon },
  { route: "/instance", icon: InformationCircleIcon },
]

export function AppSidebar() {
  const route = useRoute()
  const { overview, me } = useConsole()
  const { isMobile, setOpenMobile } = useSidebar()
  const health = overview.data ? healthOf(overview.data) : null
  const failing = health?.failing.length ?? 0
  const update = health ? (health.chatUpdate ?? health.opsUpdate) : undefined

  const go = (event: MouseEvent<HTMLAnchorElement>, target: Route) => {
    if (followLink(event, target) && isMobile) setOpenMobile(false)
  }

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              size="lg"
              render={<a href="/" onClick={(event) => go(event, "/")} />}
            >
              <div className="flex aspect-square size-8 items-center justify-center rounded-md bg-sidebar-primary text-sidebar-primary-foreground">
                <HugeiconsIcon
                  icon={ServerStack01Icon}
                  strokeWidth={2}
                  className="size-4"
                />
              </div>
              <div className="flex min-w-0 flex-1 flex-col gap-0.5 text-left leading-tight">
                {overview.data ? (
                  <span className="truncate text-sm font-semibold">
                    {overview.data.instance.id || "ponder-ops"}
                  </span>
                ) : (
                  <span className="flex h-[1lh] items-center text-sm">
                    <Skeleton className="h-3.5 w-24" />
                  </span>
                )}
                <span className="flex min-w-0 items-baseline gap-1 text-xs text-muted-foreground">
                  <span className="shrink-0">ponder-ops</span>
                  {overview.data?.versions.ponderOps ? (
                    <span className="truncate font-mono text-[11px] tracking-tight text-sidebar-foreground/70">
                      {overview.data.versions.ponderOps}
                    </span>
                  ) : null}
                </span>
              </div>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu>
              {NAV.map((item) => {
                const label = ROUTE_TITLES[item.route]
                const showFailing = item.route === "/" && failing > 0
                const showUpdate =
                  item.route === "/releases" && update !== undefined
                return (
                  <SidebarMenuItem key={item.route}>
                    <SidebarMenuButton
                      isActive={route === item.route}
                      tooltip={
                        showFailing
                          ? `${label} · ${plural(failing, "failing check")}`
                          : showUpdate
                            ? `${label} · Update available`
                            : label
                      }
                      className="relative"
                      render={
                        <a
                          href={item.route}
                          aria-current={
                            route === item.route ? "page" : undefined
                          }
                          onClick={(event) => go(event, item.route)}
                        />
                      }
                    >
                      <HugeiconsIcon icon={item.icon} strokeWidth={2} />
                      {showFailing || showUpdate ? (
                        <span
                          aria-hidden
                          className={cn(
                            "pointer-events-none absolute top-1 left-[1.375rem] hidden size-2 rounded-full ring-2 ring-sidebar group-data-[collapsible=icon]:block",
                            showFailing ? "bg-destructive" : "bg-warning"
                          )}
                        />
                      ) : null}
                      <span className="flex min-w-0 flex-1 items-center justify-between gap-2">
                        <span className="truncate">{label}</span>
                        {showFailing ? (
                          <span
                            className="text-xs font-medium text-destructive tabular-nums group-data-[collapsible=icon]:hidden"
                            aria-label={`${failing} failing checks`}
                          >
                            {failing}
                          </span>
                        ) : null}
                        {showUpdate ? (
                          <span
                            className="mr-1 inline-flex size-1.5 rounded-full bg-warning group-data-[collapsible=icon]:hidden"
                            role="img"
                            aria-label="Update available"
                          />
                        ) : null}
                      </span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                )
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter>
        {me.data ? (
          <>
            <div className="flex items-center gap-2 py-1 pl-2 group-data-[collapsible=icon]:hidden">
              <span
                className="min-w-0 flex-1 truncate text-[13px] text-sidebar-foreground"
                title={me.data.actor}
              >
                {me.data.actor}
              </span>
              {me.data.authMode === "token" ? (
                <form method="post" action="/auth/logout">
                  <Button
                    type="submit"
                    variant="ghost"
                    size="xs"
                    className="text-muted-foreground hover:text-foreground"
                  >
                    Sign out
                  </Button>
                </form>
              ) : null}
            </div>
            {me.data.authMode === "token" ? (
              <form
                method="post"
                action="/auth/logout"
                className="hidden justify-center group-data-[collapsible=icon]:flex"
              >
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        type="submit"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Sign out ${me.data.actor}`}
                        className="text-muted-foreground hover:text-foreground"
                      >
                        <HugeiconsIcon icon={Logout03Icon} strokeWidth={2} />
                      </Button>
                    }
                  />
                  <TooltipContent side="right">
                    Sign out · {me.data.actor}
                  </TooltipContent>
                </Tooltip>
              </form>
            ) : null}
          </>
        ) : null}
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  )
}
