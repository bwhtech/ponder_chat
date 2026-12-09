import { HugeiconsIcon } from "@hugeicons/react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { useCopy } from "@/hooks/use-copy"
import { Copy01Icon } from "@/lib/icons"

/**
 * A mono value that copies itself on click. It has no padding, so it sits
 * flush with the column it is in; the copy icon shows on hover and focus.
 */
export function CopyText({
  value,
  display,
  label = "Copied",
  wrap = false,
  className,
}: {
  value: string
  display?: string
  label?: string
  /** Wrap long values onto more lines instead of truncating them. */
  wrap?: boolean
  className?: string
}) {
  const copy = useCopy()
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation()
              void copy(value, label)
            }}
            className={cn(
              "group/copy touch-target inline-flex max-w-full gap-1 rounded-sm text-left font-mono text-[13px] text-foreground transition-colors duration-150 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 motion-reduce:transition-none",
              wrap ? "items-start" : "items-center",
              className
            )}
          >
            <span className={wrap ? "min-w-0 break-all" : "truncate"}>
              {display ?? value}
            </span>
            <HugeiconsIcon
              icon={Copy01Icon}
              strokeWidth={2}
              className={cn(
                "size-3 shrink-0 text-muted-foreground opacity-0 transition-opacity duration-150 group-hover/copy:opacity-100 group-focus-visible/copy:opacity-100 motion-reduce:transition-none [@media(pointer:coarse)]:opacity-100",
                wrap && "mt-1"
              )}
            />
          </button>
        }
      />
      <TooltipContent>
        Copy {value.length > 48 ? "full value" : value}
      </TooltipContent>
    </Tooltip>
  )
}

/** A copyable command or snippet block. */
export function CodeBlock({
  code,
  label = "Copied command",
}: {
  code: string
  label?: string
}) {
  const copy = useCopy()
  return (
    <div className="relative rounded-lg border bg-muted/50">
      <pre className="overflow-x-auto p-3 pr-11 font-mono text-xs leading-relaxed text-foreground">
        <code>{code}</code>
      </pre>
      <Button
        variant="ghost"
        size="icon-xs"
        className="absolute top-2 right-2"
        aria-label="Copy"
        onClick={() => void copy(code, label)}
      >
        <HugeiconsIcon icon={Copy01Icon} strokeWidth={2} />
      </Button>
    </div>
  )
}
