import { HugeiconsIcon } from "@hugeicons/react"

import { useTheme } from "@/components/theme-provider"
import { Button } from "@/components/ui/button"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { Moon02Icon, Sun03Icon } from "@/lib/icons"

function prefersDark() {
  return window.matchMedia("(prefers-color-scheme: dark)").matches
}

/** Flips between light and dark (press "d" anywhere for the same). */
export function ThemeToggle() {
  const { theme, setTheme } = useTheme()
  const dark = theme === "dark" || (theme === "system" && prefersDark())
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={dark ? "Switch to light mode" : "Switch to dark mode"}
            onClick={() => setTheme(dark ? "light" : "dark")}
          >
            <HugeiconsIcon
              icon={dark ? Sun03Icon : Moon02Icon}
              strokeWidth={2}
            />
          </Button>
        }
      />
      <TooltipContent>Toggle theme (d)</TooltipContent>
    </Tooltip>
  )
}
