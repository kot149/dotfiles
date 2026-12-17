import { atom, memberOf, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { IsOpen, Rejected } from '../types'

// Ids of the assistant text rows a Stop hook sent back, drawn folded.
const rejected = atom({ plugin: 'hide-rejected-reply', key: 'rejected' } as const, [] as Rejected)
const isOpen = atom({ plugin: 'hide-rejected-reply', key: 'isOpen' } as const, false as IsOpen)

type Block = { type: string; text?: string }
export type Entry = {
  type?: string
  uuid?: string
  isMeta?: boolean
  isSidechain?: boolean
  message?: { content?: string | Block[] }
}

const FEEDBACK = 'Stop hook feedback:'

const blocksOf = (entry: Entry): Block[] => {
  const content = entry.message?.content
  return typeof content === 'string' ? [{ type: 'text', text: content }] : (content ?? [])
}

// Reads transcript rows in order. `tail` holds the text rows after the reply's last tool call or user row; a Stop hook's feedback row sends that tail back.
export function rejectedRows(entries: readonly Entry[], tail: Rejected = []): { ids: string[]; tail: Rejected } {
  const ids: string[] = []
  let current = [...tail]
  for (const entry of entries) {
    if (entry.isSidechain === true) continue
    const blocks = blocksOf(entry)
    if (entry.type === 'assistant') {
      if (blocks.some(block => block.type === 'tool_use')) current = []
      else if (entry.uuid !== undefined && blocks.some(block => block.type === 'text' && (block.text ?? '').trim() !== '')) {
        current.push(entry.uuid)
      }
    } else if (entry.type === 'user') {
      if (entry.isMeta === true && blocks.some(block => block.type === 'text' && block.text?.startsWith(FEEDBACK) === true)) {
        ids.push(...current)
      }
      current = []
    }
  }
  return { ids, tail: current }
}

// How much of the transcript's end the first read takes.
const WINDOW = 1 << 20
// The most bytes one read may take.
const MAX_READ = (4 << 20) - 1
const THROTTLE_MS = 500

let path: string | undefined
let offset = 0
let tail: Rejected = []
let lastScan = Number.NEGATIVE_INFINITY
let scanning: Promise<void> | undefined

function parse(text: string): Entry[] {
  const entries: Entry[] = []
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    try {
      entries.push(JSON.parse(line) as Entry)
    } catch {
      // A line cut by the first read's window.
    }
  }
  return entries
}

// The `session.append` and `classic.Stop` chains can be passed on past the mods by a plugin ahead of them, so the mod reads the transcript file instead.
async function scan($: EngineInterface): Promise<void> {
  path ??= (await $.session.info()).transcriptPath
  if (path === '') return
  const { size } = await $.fs.stat(path)
  if (size < offset) {
    offset = 0
    tail = []
  }
  const start = offset === 0 ? Math.max(0, size - WINDOW) : offset
  if (size <= start) return
  const { base64 } = await $.fs.read(path, { as: 'bytes', offset: start, length: Math.min(size - start, MAX_READ) })
  const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0))
  const end = bytes.lastIndexOf(0x0a)
  if (end < 0) return
  offset = start + end + 1
  const found = rejectedRows(parse(new TextDecoder().decode(bytes.subarray(0, end))), tail)
  tail = found.tail
  if (found.ids.length === 0) return
  // A render hook may not write state, so the write runs from a timer of its own.
  $.clock.after(0, () => {
    void update($, rejected, current => [...new Set([...current, ...found.ids])])
  })
}

async function refresh($: EngineInterface): Promise<void> {
  const now = Date.now()
  if (scanning === undefined && now - lastScan >= THROTTLE_MS) {
    lastScan = now
    scanning = scan($)
      .catch(() => undefined)
      .finally(() => {
        scanning = undefined
      })
  }
  await scanning
}

function snippet(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > 40 ? `${line.slice(0, 40)}…` : line
}

export const register: Register = on => {
  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    await refresh($)
    if (!(await read($, rejected)).includes(e.requestId)) return next(e)

    const open = memberOf(isOpen, e)
    const isOpenNow = await read($, open)
    const { Box, Button, Text } = $.ui.resolve(e)
    const row = (
      <Button key="toggle" plain onPress={() => update($, open, value => !value)}>
        <Text dimColor>
          {`${isOpenNow ? '▾' : '▸'} Sent back by a Stop hook (click to ${isOpenNow ? 'hide' : 'show'}): ${snippet(e.props.text)}`}
        </Text>
      </Button>
    )
    if (!isOpenNow) return row
    return (
      <Box flexDirection="column">
        {row}
        {await next(e)}
      </Box>
    )
  })
}
