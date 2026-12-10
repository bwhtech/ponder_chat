import type { ReactNode } from "react"

/**
 * Renders GitHub release notes (Markdown) as plain React elements: headings,
 * bullet lists, paragraphs, `code`, **bold** and links. No HTML is injected,
 * so a release body cannot run script in the console.
 */
export function ReleaseNotes({ body }: { body: string }) {
  const blocks = parseBlocks(body)
  if (blocks.length === 0)
    return <p className="text-sm text-muted-foreground">No release notes.</p>
  return (
    <div className="flex flex-col gap-2 text-sm leading-relaxed">
      {blocks.map((block, index) => {
        switch (block.kind) {
          case "heading":
            return (
              <p key={index} className="pt-1 font-heading font-semibold">
                {inline(block.text)}
              </p>
            )
          case "list":
            return (
              <ul key={index} className="flex list-disc flex-col gap-1 pl-5">
                {block.items.map((item, itemIndex) => (
                  <li key={itemIndex}>{inline(item)}</li>
                ))}
              </ul>
            )
          case "code":
            return (
              <pre
                key={index}
                className="overflow-x-auto rounded-md bg-muted p-2 text-xs"
              >
                <code>{block.text}</code>
              </pre>
            )
          case "paragraph":
            return (
              <p key={index} className="text-muted-foreground">
                {inline(block.text)}
              </p>
            )
        }
      })}
    </div>
  )
}

type Block =
  | { kind: "heading"; text: string }
  | { kind: "list"; items: string[] }
  | { kind: "code"; text: string }
  | { kind: "paragraph"; text: string }

function parseBlocks(body: string): Block[] {
  const blocks: Block[] = []
  const lines = body.replace(/\r\n/g, "\n").split("\n")
  let paragraph: string[] = []
  let list: string[] | null = null
  let code: string[] | null = null

  const flush = () => {
    if (paragraph.length > 0)
      blocks.push({ kind: "paragraph", text: paragraph.join(" ") })
    paragraph = []
    if (list) blocks.push({ kind: "list", items: list })
    list = null
  }

  for (const line of lines) {
    if (code) {
      if (line.trim().startsWith("```")) {
        blocks.push({ kind: "code", text: code.join("\n") })
        code = null
      } else {
        code.push(line)
      }
      continue
    }
    const trimmed = line.trim()
    if (trimmed.startsWith("```")) {
      flush()
      code = []
      continue
    }
    if (trimmed === "") {
      flush()
      continue
    }
    const heading = /^#{1,6}\s+(.*)$/.exec(trimmed)
    if (heading) {
      flush()
      blocks.push({ kind: "heading", text: heading[1] ?? "" })
      continue
    }
    const bullet = /^[-*+]\s+(.*)$/.exec(trimmed)
    if (bullet) {
      if (paragraph.length > 0) {
        blocks.push({ kind: "paragraph", text: paragraph.join(" ") })
        paragraph = []
      }
      list = list ?? []
      list.push(bullet[1] ?? "")
      continue
    }
    if (list) {
      blocks.push({ kind: "list", items: list })
      list = null
    }
    paragraph.push(trimmed)
  }
  if (code) blocks.push({ kind: "code", text: code.join("\n") })
  flush()
  return blocks
}

const INLINE = /(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)\s]+\))/g

function inline(text: string): ReactNode[] {
  return text.split(INLINE).map((part, index) => {
    if (part.startsWith("`") && part.endsWith("`") && part.length > 1) {
      return (
        <code key={index} className="rounded bg-muted px-1 py-0.5 text-xs">
          {part.slice(1, -1)}
        </code>
      )
    }
    if (part.startsWith("**") && part.endsWith("**") && part.length > 3) {
      return <strong key={index}>{part.slice(2, -2)}</strong>
    }
    const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(part)
    if (link) {
      const href = link[2] ?? ""
      if (/^https?:\/\//.test(href)) {
        return (
          <a
            key={index}
            href={href}
            target="_blank"
            rel="noreferrer"
            className="underline underline-offset-3"
          >
            {link[1]}
          </a>
        )
      }
      return link[1]
    }
    return part
  })
}
