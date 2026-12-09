import { useState, type ComponentProps, type ReactNode } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import type { IconSvgElement } from "@hugeicons/react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import type { Resource } from "@/hooks/use-resource"
import { formatAgeLower } from "@/lib/format"
import { AlertCircleIcon, ArrowDown01Icon } from "@/lib/icons"

/** Title row for a page: heading, one-line description, at most two actions on the right. */
export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string
  description?: ReactNode
  actions?: ReactNode
}) {
  return (
    <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
      <div className="flex min-w-0 flex-col gap-1">
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        {description ? (
          <div className="text-sm text-muted-foreground">{description}</div>
        ) : null}
      </div>
      {actions ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {actions}
        </div>
      ) : null}
    </header>
  )
}

/** A section title, 12px above its content, with an optional muted subtitle and one action. */
export function SectionHeading({
  title,
  subtitle,
  action,
  id,
}: {
  title: ReactNode
  subtitle?: ReactNode
  action?: ReactNode
  id?: string
}) {
  return (
    <div
      id={id}
      className="mb-3 flex min-h-8 scroll-mt-20 flex-wrap items-center justify-between gap-x-4 gap-y-2"
    >
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <h2 className="text-sm font-semibold text-foreground">{title}</h2>
        {subtitle ? (
          <span className="text-sm text-muted-foreground">{subtitle}</span>
        ) : null}
      </div>
      {action ? (
        <div className="flex shrink-0 items-center gap-2">{action}</div>
      ) : null}
    </div>
  )
}

/** The one bordered surface used for cards, lists and tables. */
export function Surface({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "overflow-hidden rounded-lg border bg-card text-card-foreground",
        className
      )}
      {...props}
    />
  )
}

/** A card's title row, flush with the rows below it (which carry their own full-bleed dividers). */
export function SurfaceTitle({
  children,
  aside,
  id,
}: {
  children: ReactNode
  aside?: ReactNode
  id?: string
}) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-3 px-4 pt-3 pb-1.5">
      <h2 id={id} className="text-sm font-semibold">
        {children}
      </h2>
      {aside ? (
        <div className="flex shrink-0 items-center gap-2 text-[13px] text-muted-foreground">
          {aside}
        </div>
      ) : null}
    </div>
  )
}

/** A strip of stats in one bordered card, divided by hairlines (2 columns on phones). */
export function StatStrip({
  children,
  columns = 4,
}: {
  children: ReactNode
  columns?: 3 | 4
}) {
  return (
    <Surface>
      <div
        className={cn(
          "grid gap-px bg-border",
          columns === 4
            ? "grid-cols-2 lg:grid-cols-4"
            : "grid-cols-1 sm:grid-cols-3"
        )}
      >
        {children}
      </div>
    </Surface>
  )
}

/** One stat in a StatStrip: label, value, one line of context. */
export function StatCell({
  label,
  value,
  hint,
  className,
}: {
  label: ReactNode
  value: ReactNode
  hint?: ReactNode
  className?: string
}) {
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col gap-1 bg-card px-4 py-3.5",
        className
      )}
    >
      <span className="text-[13px] text-muted-foreground">{label}</span>
      <span className="min-w-0 truncate text-base font-semibold tracking-tight tabular-nums">
        {value}
      </span>
      {hint ? (
        <span className="min-w-0 text-[13px] text-muted-foreground">
          {hint}
        </span>
      ) : null}
    </div>
  )
}

/** A centred empty, offline or error state: icon, title, calm body, at most one action. */
export function EmptyState({
  icon,
  title,
  body,
  action,
  alert = false,
  className,
}: {
  icon?: IconSvgElement
  title: ReactNode
  body?: ReactNode
  action?: ReactNode
  alert?: boolean
  className?: string
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center gap-3 px-6 py-10 text-center",
        className
      )}
      role={alert ? "alert" : undefined}
    >
      {icon ? (
        <div
          className={cn(
            "flex size-9 items-center justify-center rounded-lg border",
            alert
              ? "border-destructive/25 bg-destructive/6 text-destructive"
              : "bg-muted/60 text-muted-foreground"
          )}
        >
          <HugeiconsIcon icon={icon} strokeWidth={2} className="size-4" />
        </div>
      ) : null}
      <div className="flex max-w-sm flex-col gap-1">
        <p className="text-sm font-medium text-foreground">{title}</p>
        {body ? (
          <p className="text-sm text-balance text-muted-foreground">{body}</p>
        ) : null}
      </div>
      {action ? <div className="pt-1">{action}</div> : null}
    </div>
  )
}

/**
 * A failed load. It replaces what failed (never sits over stale content):
 * "<Thing> could not load", the reason, and "Try again".
 */
export function LoadError({
  thing,
  error,
  onRetry,
  className,
}: {
  thing: string
  error: Error
  onRetry?: () => void
  className?: string
}) {
  return (
    <Surface className={className}>
      <EmptyState
        alert
        icon={AlertCircleIcon}
        title={`${thing} could not load`}
        body={error.message}
        action={
          onRetry ? (
            <Button size="sm" variant="outline" onClick={onRetry}>
              Try again
            </Button>
          ) : null
        }
      />
    </Surface>
  )
}

/** A compact one-row notice in a bordered card (~72px): empty lists, degraded sources. */
export function InlineNotice({
  icon,
  title,
  body,
  action,
  tone = "neutral",
}: {
  icon: IconSvgElement
  title: ReactNode
  body?: ReactNode
  action?: ReactNode
  tone?: "neutral" | "warning"
}) {
  return (
    <Surface className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center">
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <HugeiconsIcon
          icon={icon}
          strokeWidth={2}
          className={cn(
            "mt-0.5 size-4 shrink-0",
            tone === "warning" ? "text-warning" : "text-muted-foreground"
          )}
        />
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="text-sm font-medium">{title}</p>
          {body ? (
            <p className="text-[13px] break-words text-muted-foreground">
              {body}
            </p>
          ) : null}
        </div>
      </div>
      {action ? <div className="shrink-0 pl-7 sm:pl-0">{action}</div> : null}
    </Surface>
  )
}

/** One calm incident banner: subtle accent border and tint, one action. */
export function Banner({
  icon,
  title,
  body,
  action,
  tone = "destructive",
}: {
  icon: IconSvgElement
  title: ReactNode
  body?: ReactNode
  action?: ReactNode
  tone?: "destructive" | "warning" | "neutral"
}) {
  return (
    <div
      role={tone === "destructive" ? "alert" : "status"}
      className={cn(
        "flex flex-col gap-3 rounded-lg border px-4 py-3.5 sm:flex-row sm:items-center",
        tone === "destructive" &&
          "border-destructive/30 bg-destructive/[0.04] dark:bg-destructive/[0.07]",
        tone === "warning" &&
          "border-warning/30 bg-warning/[0.05] dark:bg-warning/[0.07]",
        tone === "neutral" && "bg-card"
      )}
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <HugeiconsIcon
          icon={icon}
          strokeWidth={2}
          className={cn(
            "mt-0.5 size-4 shrink-0",
            tone === "destructive" && "text-destructive",
            tone === "warning" && "text-warning",
            tone === "neutral" && "text-muted-foreground"
          )}
        />
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="text-sm font-medium text-foreground">{title}</p>
          {body ? (
            <div className="text-[13px] text-pretty text-muted-foreground">
              {body}
            </div>
          ) : null}
        </div>
      </div>
      {action ? <div className="shrink-0 pl-7 sm:pl-0">{action}</div> : null}
    </div>
  )
}

/** The down chevron used by every disclosure: it turns over (180°) when open. */
export function Chevron({
  open,
  className,
}: {
  open: boolean
  className?: string
}) {
  return (
    <HugeiconsIcon
      icon={ArrowDown01Icon}
      strokeWidth={2}
      aria-hidden
      className={cn(
        "size-3.5 shrink-0 text-muted-foreground transition-transform duration-200 ease-out motion-reduce:transition-none",
        open && "rotate-180",
        className
      )}
    />
  )
}

/** A quiet show/hide toggle: label, then a down chevron that turns over when open. */
export function DisclosureButton({
  open,
  onToggle,
  children,
  className,
  controls,
}: {
  open: boolean
  onToggle: () => void
  children: ReactNode
  className?: string
  controls?: string
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={controls}
      onClick={onToggle}
      className={cn(
        "touch-target inline-flex items-center gap-1 rounded-md text-[13px] font-medium text-muted-foreground transition-colors duration-150 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 motion-reduce:transition-none",
        className
      )}
    >
      {children}
      <Chevron open={open} className="text-current" />
    </button>
  )
}

/** A label/value row for read-only settings: 13px label over 13px value, one size. Padded itself, so dividers run full-bleed. */
export function DetailRow({
  label,
  children,
  action,
}: {
  label: ReactNode
  children: ReactNode
  action?: ReactNode
}) {
  return (
    <div className="grid grid-cols-1 gap-x-4 gap-y-0.5 px-4 py-2.5 text-[13px] sm:grid-cols-[9.5rem_minmax(0,1fr)]">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1.5 text-foreground">
        <span className="min-w-0 break-words">{children}</span>
        {action ? <span className="shrink-0">{action}</span> : null}
      </dd>
    </div>
  )
}

/** A skeleton that keeps the loaded layout: a header strip and content blocks. */
export function PageSkeleton({
  blocks = 2,
  strip = 4,
}: {
  blocks?: number
  strip?: 0 | 3 | 4
}) {
  return (
    <div className="space-y-8" aria-busy="true" aria-label="Loading">
      {strip === 0 ? null : <SkeletonStrip cells={strip} />}
      {Array.from({ length: blocks }, (_, index) => (
        <div key={index}>
          <div className="mb-3 flex min-h-8 items-center">
            <Skeleton className="h-3.5 w-28" />
          </div>
          <Surface className="divide-y">
            {Array.from({ length: 3 }, (_, row) => (
              <div
                key={row}
                className="flex items-center justify-between gap-4 px-4 py-3"
              >
                <Skeleton className="h-3.5 w-40" />
                <Skeleton className="h-3.5 w-16" />
              </div>
            ))}
          </Surface>
        </div>
      ))}
    </div>
  )
}

function SkeletonStrip({ cells }: { cells: 3 | 4 }) {
  return (
    <Surface>
      <div
        className={cn(
          "grid gap-px bg-border",
          cells === 4
            ? "grid-cols-2 lg:grid-cols-4"
            : "grid-cols-1 sm:grid-cols-3"
        )}
      >
        {Array.from({ length: cells }, (_, index) => (
          <div key={index} className="flex flex-col gap-1 bg-card px-4 py-3.5">
            <span className="flex h-[1lh] items-center text-[13px]">
              <Skeleton className="h-3 w-20" />
            </span>
            <span className="flex h-[1lh] items-center text-base">
              <Skeleton className="h-4 w-24" />
            </span>
            <span className="flex h-[1lh] items-center text-[13px]">
              <Skeleton className="h-3 w-28" />
            </span>
          </div>
        ))}
      </div>
    </Surface>
  )
}

/** A card title row and `rows` label/value rows, as the loaded cards draw them. */
function SkeletonCard({
  title,
  rows,
  className,
}: {
  title: string
  rows: number
  className?: string
}) {
  return (
    <Surface className={cn("flex flex-col", className)}>
      <div className="flex min-h-11 items-center px-4 pt-3 pb-1.5">
        <span className="text-sm font-semibold text-muted-foreground/70">
          {title}
        </span>
      </div>
      <div className="flex flex-1 flex-col divide-y border-t">
        {Array.from({ length: rows }, (_, row) => (
          <div
            key={row}
            className="flex min-h-12 flex-1 items-center justify-between gap-4 px-4 py-2.5"
          >
            <Skeleton className="h-3.5 w-28" />
            <Skeleton className="h-3.5 w-16" />
          </div>
        ))}
      </div>
    </Surface>
  )
}

/**
 * The Overview while it loads, in its loaded shape: the stat strip, the health
 * checks card, the collapsed "Recent alerts" bar, then Services beside Host resources.
 */
export function OverviewSkeleton() {
  return (
    <div className="space-y-8" aria-busy="true" aria-label="Loading">
      <SkeletonStrip cells={4} />
      <section>
        <div className="mb-3 flex min-h-8 items-center">
          <span className="text-sm font-semibold text-muted-foreground/70">
            Health checks
          </span>
        </div>
        <Surface>
          <div className="flex min-h-11 items-center justify-between gap-3 px-4 py-2.5">
            <Skeleton className="h-3.5 w-36" />
            <Skeleton className="h-3.5 w-24" />
          </div>
        </Surface>
      </section>
      <Surface>
        <div className="flex min-h-12 items-center justify-between gap-3 px-4 py-3">
          <span className="text-sm font-semibold text-muted-foreground/70">
            Recent alerts &amp; summaries
          </span>
          <Skeleton className="size-4 rounded-sm" />
        </div>
      </Surface>
      <div className="grid items-stretch gap-4 lg:grid-cols-2">
        <SkeletonCard title="Services" rows={4} />
        <Surface className="flex flex-col">
          <div className="flex min-h-11 items-center px-4 pt-3 pb-1.5">
            <span className="text-sm font-semibold text-muted-foreground/70">
              Host resources
            </span>
          </div>
          <div className="flex flex-1 flex-col justify-center gap-4 border-t px-4 py-4">
            {Array.from({ length: 2 }, (_, index) => (
              <div key={index} className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between">
                  <Skeleton className="h-3.5 w-16" />
                  <Skeleton className="h-3.5 w-20" />
                </div>
                <Skeleton className="h-1.5 w-full rounded-full" />
                <Skeleton className="h-3 w-28" />
              </div>
            ))}
          </div>
          <div className="grid grid-cols-3 border-t">
            {Array.from({ length: 3 }, (_, index) => (
              <div
                key={index}
                className="flex flex-col gap-1.5 px-4 py-3 not-first:border-l"
              >
                <Skeleton className="h-3 w-14" />
                <Skeleton className="h-3.5 w-12" />
              </div>
            ))}
          </div>
        </Surface>
      </div>
    </div>
  )
}

/** A quiet line when a refresh failed but older data is still shown. */
export function StaleNotice({
  resource,
}: {
  resource: Pick<Resource<unknown>, "error" | "updatedAt" | "refresh">
}) {
  const [retrying, setRetrying] = useState(false)
  if (!resource.error) return null
  const retry = async () => {
    setRetrying(true)
    try {
      await resource.refresh()
    } finally {
      setRetrying(false)
    }
  }
  return (
    <p
      className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-muted-foreground"
      role="status"
      title={resource.error.message}
    >
      <span
        className="inline-flex size-1.5 rounded-full bg-warning"
        aria-hidden
      />
      <span>
        Could not refresh
        {resource.updatedAt
          ? ` · Last updated ${formatAgeLower(new Date(resource.updatedAt).toISOString())}`
          : ""}
      </span>
      <button
        type="button"
        disabled={retrying}
        onClick={() => void retry()}
        className="touch-target inline-flex items-center gap-1.5 rounded-sm font-medium text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 disabled:text-muted-foreground disabled:no-underline"
      >
        {retrying ? <Spinner className="size-3" /> : null}
        {retrying ? "Retrying…" : "Try again"}
      </button>
    </p>
  )
}
