import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent"
import { UiNode } from "@oh-my-pi/pi-tui"
import { defineRolePainter, painterFor, type Painter } from "@oh-my-pi/pi-tui/term/paint"

// Assistant text renderers return Markdown. Only the terminal painter sees the hovered link.
export default function (pi: ExtensionAPI) {
  let restore: (() => void) | undefined
  pi.on("session_start", (_, ctx) => {
    if (!ctx.hasUI || ctx.agent.kind === "sub" || restore) return
    const role = "omp.assistant"
    const assistant = new UiNode("col", { role })
    const paint = painterFor(assistant)
    if (!paint) return
    const styled: Painter = (node, cx) => {
      const block = paint(node, cx)
      if (!block.hits) return block
      let rows: string[] | undefined
      for (const hit of block.hits) {
        if (!hit.item?.startsWith("stop-reply:")) continue
        const line = Bun.stripANSI(block.rows[hit.row]!)
        const end = line.trimEnd().length
        const pad = " ".repeat(hit.col)
        if (!line.startsWith(pad) || Bun.stringWidth(line.slice(0, end)) > hit.col + hit.width) continue
        const label = cx.theme.fg("muted", line.slice(hit.col, end))
        const hovered = cx.hovered(hit.node)?.item === hit.item
        rows ??= block.rows.slice()
        rows[hit.row] = pad + (hovered ? cx.theme.style("inverse", label) : label) + line.slice(end)
      }
      return rows ? { ...block, rows } : block
    }
    defineRolePainter("col", role, styled)
    restore = () => {
      if (painterFor(assistant) === styled) defineRolePainter("col", role, paint)
    }
  })
  pi.on("session_shutdown", () => {
    restore?.()
    restore = undefined
  })
}
