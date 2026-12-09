import type { ComponentProps } from "react"
import { cn } from "cn"

import { buttonVariants } from "@/components/ui/button"
import { followLink } from "@/lib/router"

/**
 * A real <a href> to another console page. Plain clicks navigate in place;
 * middle-click and Cmd/Ctrl-click open a new tab like any link.
 */
export function AppLink({
  href,
  onClick,
  className,
  ...props
}: ComponentProps<"a"> & { href: string }) {
  return (
    <a
      href={href}
      className={className}
      onClick={(event) => {
        onClick?.(event)
        followLink(event, href)
      }}
      {...props}
    />
  )
}

/** An AppLink styled as a button. */
export function ButtonLink({
  variant = "outline",
  size = "sm",
  className,
  ...props
}: ComponentProps<typeof AppLink> & {
  variant?: "default" | "outline" | "ghost" | "secondary"
  size?: "xs" | "sm" | "default"
}) {
  return (
    <AppLink
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  )
}

/** An inline text link: foreground, a faint underline at rest that darkens on hover. */
export function TextLink({
  className,
  ...props
}: ComponentProps<typeof AppLink>) {
  return (
    <AppLink
      className={cn(
        "touch-target rounded-sm font-medium text-foreground underline decoration-foreground/30 underline-offset-2 transition-[text-decoration-color] duration-150 outline-none hover:decoration-foreground focus-visible:decoration-foreground focus-visible:ring-3 focus-visible:ring-ring/50 motion-reduce:transition-none",
        className
      )}
      {...props}
    />
  )
}
