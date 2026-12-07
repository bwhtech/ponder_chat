import { useEffect, useRef } from "react"

import { AppSidebar } from "@/components/console/app-sidebar"
import { StatusBar } from "@/components/console/status-bar"
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar"
import { Toaster } from "@/components/ui/sonner"
import { TooltipProvider } from "@/components/ui/tooltip"
import { ConsoleProvider, useConsole } from "@/hooks/use-console"
import { ROUTE_TITLES, useRoute, type Route } from "@/lib/router"
import { BackupsPage } from "@/pages/backups"
import { InstancePage } from "@/pages/instance"
import { LogsPage } from "@/pages/logs"
import { OverviewPage } from "@/pages/overview"
import { ReleasesPage } from "@/pages/releases"

function Page({ route }: { route: Route }) {
  switch (route) {
    case "/":
      return <OverviewPage />
    case "/backups":
      return <BackupsPage />
    case "/releases":
      return <ReleasesPage />
    case "/logs":
      return <LogsPage />
    case "/instance":
      return <InstancePage />
  }
}

function Shell() {
  const route = useRoute()
  const { overview } = useConsole()
  const instance = overview.data?.instance.id

  const main = useRef<HTMLElement>(null)
  const lastRoute = useRef(route)

  useEffect(() => {
    document.title = `${ROUTE_TITLES[route]} · ${instance || "ponder-ops"}`
  }, [route, instance])

  // After an in-app navigation, move focus to the new page (not on first load).
  useEffect(() => {
    if (lastRoute.current === route) return
    lastRoute.current = route
    main.current?.focus({ preventScroll: true })
  }, [route])

  return (
    <SidebarProvider>
      <a
        href="#main"
        className="sr-only rounded-md bg-background px-3 py-2 text-sm font-medium shadow-md ring-1 ring-border focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        Skip to content
      </a>
      <AppSidebar />
      <SidebarInset className="min-w-0">
        <StatusBar title={ROUTE_TITLES[route]} />
        <main
          id="main"
          ref={main}
          tabIndex={-1}
          aria-label={ROUTE_TITLES[route]}
          className="mx-auto flex w-full max-w-5xl flex-1 flex-col px-4 py-6 outline-none sm:px-5 md:px-8 md:py-7"
        >
          <Page route={route} />
        </main>
      </SidebarInset>
    </SidebarProvider>
  )
}

export function App() {
  return (
    <TooltipProvider>
      <ConsoleProvider>
        <Shell />
      </ConsoleProvider>
      <Toaster position="bottom-right" closeButton />
    </TooltipProvider>
  )
}

export default App
