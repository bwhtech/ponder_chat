import { useCallback } from "react"
import { toast } from "sonner"

/** Copies text to the clipboard and confirms with a toast. */
export function useCopy() {
  return useCallback(async (text: string, label = "Copied") => {
    try {
      await navigator.clipboard.writeText(text)
      toast.success(label, {
        description: text.length > 80 ? `${text.slice(0, 80)}…` : text,
      })
    } catch {
      toast.error("Could not copy to the clipboard")
    }
  }, [])
}
