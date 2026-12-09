import type { ReactNode } from "react"
import { cn } from "cn"

import { AppLink } from "@/components/console/app-link"
import { Dot } from "@/components/console/status"
import { ThemeToggle } from "@/components/console/theme-toggle"
import { buttonVariants } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import { SidebarTrigger } from "@/components/ui/sidebar"
import { useConsole } from "@/hooks/use-console"
import { healthOf } from "@/lib/health"
import { useRoute } from "@/lib/router"

/**
 * The quiet top bar: where you are on the left and, only when something needs
 * the operator, one contextual link on the right. A healthy instance shows
 * nothing but the theme toggle. On phones the page H1 sits right below, so
 * the bar names the instance instead of repeating the page title.
 */
export function StatusBar({ title }: { title: string }) {
  const { overview } = useConsole()
  const instance = overview.data?.instance.id

  return (
    <header className="sticky top-0 z-10 flex h-12 shrink-0 items-center gap-2 border-b bg-background/90 px-3 backdrop-blur-md md:px-4">
      <SidebarTrigger className="-ml-1" />
      <Separator
        orientation="vertical"
        className="mx-1 data-vertical:h-4 data-vertical:self-center"
      />
      <nav
        aria-label="Breadcrumb"
        className="flex min-w-0 items-center gap-1.5 text-sm"
      >
        {instance ? (
          <>
            <span className="truncate font-medium text-foreground sm:font-normal sm:text-muted-foreground">
              {instance}
            </span>
            <span
              className="hidden text-muted-foreground/60 sm:inline"
              aria-hidden
            >
              /
            </span>
          </>
        ) : null}
        <span
          className={cn(
            "truncate font-medium text-foreground",
            instance && "hidden sm:inline"
          )}
          aria-current="page"
        >
          {title}
        </span>
      </nav>
      <div className="ml-auto flex items-center gap-1">
        <ContextLink />
        <ThemeToggle />
      </div>
    </header>
  )
}

const CONTEXT_LINK = cn(
  buttonVariants({ variant: "ghost", size: "sm" }),
  "gap-1.5 text-[13px] font-medium"
)

/** At most one link, in priority order: lost connection, failing checks, draining, update. */
function ContextLink() {
  const { overview } = useConsole()
  const route = useRoute()
  const data = overview.data

  if (overview.error && !overview.loading) {
    return (
      <span
        className="inline-flex items-center gap-1.5 px-2 text-[13px] text-muted-foreground"
        role="status"
      >
        <Dot tone="destructive" />
        Connection lost
      </span>
    )
  }
  if (!data) return null
  const health = healthOf(data)
  const failing = health.failing.length

  if (failing > 0) {
    return (
      <Link
        href="/#health-checks"
        onSamePage={
          route === "/"
            ? () => {
                const target = document.getElementById("health-checks")
                if (!target) return
                const reduce = window.matchMedia(
                  "(prefers-reduced-motion: reduce)"
                ).matches
                target.scrollIntoView({
                  behavior: reduce ? "auto" : "smooth",
                  block: "start",
                })
              }
            : undefined
        }
      >
        <Dot tone="destructive" />
        {failing === 1 ? "1 issue" : `${failing} issues`}
      </Link>
    )
  }
  if (health.draining) {
    return (
      <Link href="/releases">
        <Dot tone="warning" pulse />
        Draining
      </Link>
    )
  }
  if (health.chatUpdate || health.opsUpdate) {
    return (
      <Link href="/releases">
        <Dot tone="warning" />
        Update available
      </Link>
    )
  }
  return null
}

function Link({
  href,
  onSamePage,
  children,
}: {
  href: string
  onSamePage?: () => void
  children: ReactNode
}) {
  return (
    <AppLink
      href={href}
      className={CONTEXT_LINK}
      onClick={(event) => {
        if (
          !onSamePage ||
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey
        )
          return
        event.preventDefault()
        onSamePage()
      }}
    >
      {children}
    </AppLink>
  )
}
