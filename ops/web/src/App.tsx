import { useEffect } from "react"

import { AppSidebar } from "@/components/console/app-sidebar"
import { StatusBar } from "@/components/console/status-bar"
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar"
import { Toaster } from "@/components/ui/sonner"
import { TooltipProvider } from "@/components/ui/tooltip"
import { ConsoleProvider, useConsole } from "@/hooks/use-console"
import { useRoute, type Route } from "@/lib/router"
import { BackupsPage } from "@/pages/backups"
import { InstancePage } from "@/pages/instance"
import { LogsPage } from "@/pages/logs"
import { OverviewPage } from "@/pages/overview"
import { ReleasesPage } from "@/pages/releases"

const TITLES: Record<Route, string> = {
  "/": "Overview",
  "/backups": "Backups",
  "/releases": "Releases & updates",
  "/logs": "Logs",
  "/instance": "Instance info",
}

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

  useEffect(() => {
    document.title = `${TITLES[route]} · ${instance || "ponder-ops"}`
  }, [route, instance])

  return (
    <SidebarProvider>
      <AppSidebar />
      <SidebarInset className="min-w-0">
        <StatusBar title={TITLES[route]} />
        <div className="flex flex-1 flex-col p-4 md:p-6">
          <div className="mx-auto flex w-full max-w-7xl flex-1 flex-col">
            <Page route={route} />
          </div>
        </div>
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
