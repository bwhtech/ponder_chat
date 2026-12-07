import type { MouseEvent } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import type { IconSvgElement } from "@hugeicons/react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from "@/components/ui/sidebar"
import { Skeleton } from "@/components/ui/skeleton"
import { useConsole } from "@/hooks/use-console"
import {
  DashboardSquare01Icon,
  DatabaseIcon,
  InformationCircleIcon,
  Logout01Icon,
  Rocket01Icon,
  ScrollIcon,
  ServerStack01Icon,
} from "@/lib/icons"
import { navigate, useRoute, type Route } from "@/lib/router"

const NAV: { route: Route; label: string; icon: IconSvgElement }[] = [
  { route: "/", label: "Overview", icon: DashboardSquare01Icon },
  { route: "/backups", label: "Backups", icon: DatabaseIcon },
  { route: "/releases", label: "Releases", icon: Rocket01Icon },
  { route: "/logs", label: "Logs", icon: ScrollIcon },
  { route: "/instance", label: "Instance Info", icon: InformationCircleIcon },
]

export function AppSidebar() {
  const route = useRoute()
  const { overview, me } = useConsole()
  const { isMobile, setOpenMobile } = useSidebar()
  const failing = (overview.data?.checks ?? []).filter((check) => check.status === "failing").length
  const update = overview.data?.versions.ponderChatUpdateAvailable ?? overview.data?.versions.ponderOpsUpdateAvailable

  const go = (event: MouseEvent<HTMLAnchorElement>, target: Route) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return
    event.preventDefault()
    navigate(target)
    if (isMobile) setOpenMobile(false)
  }

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" render={<a href="/" onClick={(event) => go(event, "/")} />}>
              <div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
                <HugeiconsIcon icon={ServerStack01Icon} strokeWidth={2} className="size-4" />
              </div>
              <div className="grid flex-1 text-left text-sm leading-tight">
                {overview.data ? (
                  <span className="truncate font-medium">{overview.data.instance.id || "ponder-ops"}</span>
                ) : (
                  <Skeleton className="h-4 w-24" />
                )}
                <span className="flex items-center gap-1 truncate text-xs text-muted-foreground">
                  ponder-ops
                  {overview.data?.versions.ponderOps ? (
                    <Badge variant="outline" className="h-4 px-1.5 text-[10px]">
                      {overview.data.versions.ponderOps}
                    </Badge>
                  ) : null}
                </span>
              </div>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel>Console</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {NAV.map((item) => (
                <SidebarMenuItem key={item.route}>
                  <SidebarMenuButton
                    isActive={route === item.route}
                    tooltip={item.label}
                    render={<a href={item.route} onClick={(event) => go(event, item.route)} />}
                  >
                    <HugeiconsIcon icon={item.icon} strokeWidth={2} />
                    <span>{item.label}</span>
                    {item.route === "/" && failing > 0 ? (
                      <Badge variant="destructive" className="ml-auto">
                        {failing}
                      </Badge>
                    ) : null}
                    {item.route === "/releases" && update ? (
                      <Badge variant="warning" className="ml-auto">
                        new
                      </Badge>
                    ) : null}
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter>
        {me.data ? (
          <div className="flex items-center gap-2 px-2 py-1 group-data-[collapsible=icon]:hidden">
            <div className="grid min-w-0 flex-1 text-xs leading-tight">
              <span className="truncate font-medium">{me.data.actor}</span>
              <span className="truncate text-muted-foreground">auth: {me.data.authMode}</span>
            </div>
            {me.data.authMode === "token" ? (
              <form method="post" action="/auth/logout">
                <Button type="submit" variant="ghost" size="icon-sm" aria-label="Sign out">
                  <HugeiconsIcon icon={Logout01Icon} strokeWidth={2} />
                </Button>
              </form>
            ) : null}
          </div>
        ) : null}
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  )
}
