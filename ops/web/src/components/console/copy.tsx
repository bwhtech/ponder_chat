import { HugeiconsIcon } from "@hugeicons/react"

import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useCopy } from "@/hooks/use-copy"
import { Copy01Icon } from "@/lib/icons"

/** Shows a shortened value; clicking copies the full value. */
export function CopyText({ value, display, label = "Copied" }: { value: string; display?: string; label?: string }) {
  const copy = useCopy()
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button variant="ghost" size="xs" className="font-mono" onClick={() => void copy(value, label)}>
            {display ?? value}
            <HugeiconsIcon icon={Copy01Icon} strokeWidth={2} data-icon="inline-end" />
          </Button>
        }
      />
      <TooltipContent>Copy {value.length > 64 ? "value" : value}</TooltipContent>
    </Tooltip>
  )
}

/** A copyable command or snippet block. */
export function CodeBlock({ code, label = "Copied command" }: { code: string; label?: string }) {
  const copy = useCopy()
  return (
    <div className="relative rounded-lg bg-muted">
      <pre className="overflow-x-auto p-3 pr-12 text-xs leading-relaxed">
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
