import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionMessage } from 'claude-code'

import type { Prompt } from '../types'

const prompts = atom({ plugin: 'prompt-nav', key: 'prompts' } as const, [], {
  shape: 'prompts-1',
})

// One vertical bar per prompt in its own cell: the right 3/8 of the cell,
// the rest the gap to the next bar.
// The terminal inverts a Button under the pointer, which would swap a block's
// filled and empty parts; drawing the left 5/8 block inverse shows the right
// 3/8 and keeps that shape when the pointer inverts it again.
const BAR = '▋'
const GAP = 0
// Columns kept at the band's right end for the jump-to-bottom button.
const BOTTOM_COLUMNS = 3
// The share of the band's width the bars may take; the rest shows a preview.
const BAR_SHARE = 0.5

// The newest SHADES prompts get one shade each, brightest first; older ones
// share the dimmest. The shades scale the dark theme's `suggestion` color.
const SHADES = 4
const DIMMEST = 0.4
const BASE = [0xb1, 0xb9, 0xf9]
const COLORS = Array.from({ length: SHADES }, (_, level) => {
  const scale = 1 - ((1 - DIMMEST) * level) / Math.max(1, SHADES - 1)
  return `#${BASE.map(c => Math.round(c * scale).toString(16).padStart(2, '0')).join('')}`
})

const WIDE =
  /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6\u{1F300}-\u{1FAFF}\u{20000}-\u{3FFFD}]/u

// Right-aligns `text` in exactly `columns` cells, cutting it with an ellipsis.
function alignRight(text: string, columns: number): string {
  let out = ''
  let width = 0
  for (const char of text) {
    const cells = WIDE.test(char) ? 2 : 1
    if (width + cells > columns - 1) {
      return `${out}…${' '.repeat(Math.max(0, columns - width - 1))}`
    }
    out += char
    width += cells
  }
  return ' '.repeat(columns - width) + out
}

// Blocks the harness wraps around or appends to a user message.
const HIDDEN_TAGS =
  /<(system-reminder|local-command-caveat|local-command-stdout|local-command-stderr|command-message|command-args|command-name)>[\s\S]*?<\/\1>/g
const NOT_PROMPTS = [
  '<task-notification>',
  '<bash-stdout>',
  '<bash-stderr>',
  '[Request interrupted',
  'Base directory for this skill:',
]
// Commands that start a new conversation rather than ask anything.
const SKIPPED_COMMANDS = new Set(['/clear', '/new'])

function toPrompt(message: SessionMessage): Prompt | undefined {
  if (message.role !== 'user' || message.uuid === undefined) return undefined
  if ((message.toolResults?.length ?? 0) > 0) return undefined
  const raw = message.text.trim()
  if (NOT_PROMPTS.some(prefix => raw.startsWith(prefix))) return undefined

  const bash = /<bash-input>([\s\S]*?)<\/bash-input>/.exec(raw)?.[1]
  if (bash !== undefined) {
    return { id: message.uuid, text: `! ${bash.replace(/\s+/g, ' ').trim()}` }
  }

  const command = /<command-name>([^<]*)<\/command-name>/.exec(raw)?.[1]
  if (command !== undefined) {
    if (SKIPPED_COMMANDS.has(command.trim())) return undefined
    const args = /<command-args>([^<]*)<\/command-args>/.exec(raw)?.[1] ?? ''
    return { id: message.uuid, text: `${command} ${args}`.trim() }
  }

  const text = raw.replace(HIDDEN_TAGS, '').replace(/\s+/g, ' ').trim()
  return text === '' ? undefined : { id: message.uuid, text }
}

// The uuid of the last message read; a reload starts over with a full read.
let seen: string | undefined

async function refresh($: EngineInterface): Promise<void> {
  const range = seen === undefined ? { last: 4096 } : { after: seen }
  const found = await $.session.messages(range)
  if ('deny' in found) {
    // The row read on from is gone (/clear, compaction): read everything again.
    if (seen === undefined) return
    seen = undefined
    return refresh($)
  }

  const fresh = found.flatMap(message => toPrompt(message) ?? [])
  const isFull = seen === undefined
  seen = found.at(-1)?.uuid ?? seen
  await update($, prompts, list => {
    const base = isFull ? [] : list
    const ids = new Set(base.map(prompt => prompt.id))
    return [...base, ...fresh.filter(prompt => !ids.has(prompt.id))]
  })
}

async function jumpTo($: EngineInterface, id: string): Promise<void> {
  const moved = await $.ui.scroll({ to: { requestId: id }, block: 'start' })
  if (moved.deny !== undefined) $.ui.toast(`Cannot jump: ${moved.deny}`)
}

// Jumps to the newest message the transcript can find a row for.
async function toBottom($: EngineInterface): Promise<void> {
  const found = await $.session.messages({ last: 20 })
  if ('deny' in found) return
  for (const message of [...found].reverse()) {
    if (message.uuid === undefined) continue
    const moved = await $.ui.scroll({
      to: { requestId: message.uuid },
      block: 'end',
    })
    if (moved.deny === undefined) return
  }
  $.ui.toast('Cannot scroll to the bottom')
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    seen = undefined
    await refresh($)
    return started
  })

  on('turn.start', async ($, e, next) => {
    const started = await next(e)
    if (e.agentId === undefined) await refresh($)
    return started
  })

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (e.agentId === undefined) await refresh($)
    return done
  })

  // One row above the prompt: a vertical bar per prompt and a button that
  // jumps to the bottom, right-aligned; hovering a bar shows its prompt in
  // the free room to their left.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const list = await read($, prompts)
    if (e.props.hasSurvey || list.length === 0) return next(e)

    const { Box, Button, Text } = $.ui.resolve(e)
    const columns = Math.max(8, e.props.bodyColumns)
    const room = Math.floor(columns * BAR_SHARE) - BOTTOM_COLUMNS
    const shown = list.slice(-Math.max(1, Math.floor((room + GAP) / (1 + GAP))))
    const offset = list.length - shown.length
    const barColumns = shown.length * (1 + GAP) - GAP + BOTTOM_COLUMNS
    const previewColumns = Math.max(1, columns - barColumns - 1)

    return (
      <Box flexDirection="row" height={1}>
        {shown.map((prompt, index) => (
          <Box
            position="absolute"
            top={0}
            left={0}
            width={previewColumns}
            display="none"
            hover={{ display: 'flex', scope: `prompt:${prompt.id}` }}
          >
            <Text wrap="clip" color="claude">
              {alignRight(`${offset + index + 1}. ${prompt.text}`, previewColumns)}
            </Text>
          </Box>
        ))}
        <Box flexGrow={1} />
        {shown.map((prompt, index) => (
          <Box
            marginLeft={index === 0 ? 0 : GAP}
            hover={{ scope: `prompt:${prompt.id}` }}
          >
            <Button
              key={prompt.id}
              plain
              label={prompt.text.slice(0, 80)}
              onPress={() => jumpTo($, prompt.id)}
            >
              <Text
                color={COLORS[Math.min(shown.length - 1 - index, SHADES - 1)]}
                inverse
                hover={{ scope: `prompt:${prompt.id}`, color: 'claude' }}
              >
                {BAR}
              </Text>
            </Button>
          </Box>
        ))}
        <Box width={1} />
        <Button key="bottom" plain label="Jump to bottom" onPress={() => toBottom($)}>
          <Text dimColor>⤓</Text>
        </Button>
      </Box>
    )
  })
}
