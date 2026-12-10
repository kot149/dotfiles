import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionMessage, UiPressArgument } from 'claude-code'

import type { OpenPrompt } from '../types'

// The prompt whose action row is shown under its card, by message id.
const open = atom({ plugin: 'custom-user-message', key: 'open' } as const, null as OpenPrompt)

type Action = 'rewind' | 'fork'

// Origins of prompts the person sent themselves.
const OWN_ORIGINS = new Set(['composer', 'bridge'])

const isPromptRow = (message: SessionMessage) =>
  message.role === 'user' && (message.toolResults?.length ?? 0) === 0

// The same row's position from the end among rows with its text, so a list that holds other rows (or older ones) can still be matched against it.
function occurrenceFromEnd(rows: readonly SessionMessage[], index: number): number {
  const text = rows[index]?.text
  return rows.slice(index + 1).filter(row => isPromptRow(row) && row.text === text).length
}

function findFromEnd(rows: readonly SessionMessage[], text: string, occurrence: number): number {
  let seen = 0
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index]
    if (row === undefined || !isPromptRow(row) || row.text !== text) continue
    if (seen === occurrence) return index
    seen++
  }
  return -1
}

// The rows ahead of the prompt with id `uuid`, each carrying the handle `$.session.load` needs. A read by `last` carries uuids and a read by `id` handles, so the prompt is matched across the two by text and position.
async function rowsBefore(
  $: EngineInterface,
  uuid: string,
): Promise<{ kept: SessionMessage[]; sessionId: string } | { error: string }> {
  const byUuid = await $.session.messages({ last: 4096 })
  if ('deny' in byUuid) return { error: byUuid.deny }
  const index = byUuid.findIndex(row => row.uuid === uuid)
  const target = byUuid[index]
  if (target === undefined) return { error: 'the prompt is no longer in the conversation' }

  const sessionId = await $.session.id()
  const byHandle = await $.session.messages({ id: sessionId })
  if ('deny' in byHandle) return { error: byHandle.deny }
  const at = findFromEnd(byHandle, target.text, occurrenceFromEnd(byUuid, index))
  if (at < 0) return { error: 'the prompt is before the last compaction' }
  return { kept: byHandle.slice(0, at), sessionId }
}

function snippet(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > 40 ? `${line.slice(0, 40)}…` : line
}

async function act($: EngineInterface, action: Action, uuid: string, text: string): Promise<void> {
  await update($, open, () => null)
  const found = await rowsBefore($, uuid)
  if ('error' in found) {
    $.ui.toast(`Cannot ${action}: ${found.error}`)
    return
  }
  if (action === 'rewind' && found.kept.length === 0) {
    $.ui.toast('Cannot rewind to the first prompt: use /clear')
    return
  }

  try {
    const loaded = await $.session.load(
      action === 'rewind' ? { id: found.sessionId, messages: found.kept } : { messages: found.kept },
    )
    if (loaded.skip !== undefined) {
      $.ui.toast(`Cannot ${action}: ${loaded.skip}`)
      return
    }
  } catch (error) {
    $.ui.toast(`Cannot ${action}: ${error instanceof Error ? error.message : String(error)}`)
    return
  }
  await $.prompt.fill({ text, mode: 'replace' })
}

async function copy($: EngineInterface, text: string, surface: UiPressArgument['surface']): Promise<void> {
  await update($, open, () => null)
  const copied = await $.ui.copy({ text, surface })
  $.ui.toast(copied.isCopied ? 'Copied the prompt' : `Cannot copy: ${copied.reason}`)
}

type Background ={ color: string; hover: string }

// The engine's userMessageBackground and its hover color per theme, as Claude Code 2.1.337 defines them (its ansi: colors as Ink's names); no theme key names them, so the theme setting picks one. Any other theme draws as dark.
const DARK: Background = { color: 'rgb(55, 55, 55)', hover: 'rgb(70, 70, 70)' }
const BACKGROUNDS: Record<string, Background> = {
  light: { color: 'rgb(240, 240, 240)', hover: 'rgb(252, 252, 252)' },
  'light-daltonized': { color: 'rgb(220, 220, 220)', hover: 'rgb(232, 232, 232)' },
  'light-ansi': { color: 'white', hover: 'whiteBright' },
  'dark-ansi': { color: 'blackBright', hover: 'black' },
}

let themeBackground: Background | undefined

async function background($: EngineInterface): Promise<Background> {
  if (themeBackground === undefined) {
    try {
      const theme = (await $.config.list()).find(row => row.key === 'theme')?.value
      themeBackground = (typeof theme === 'string' && BACKGROUNDS[theme]) || DARK
    } catch {
      return DARK
    }
  }
  return themeBackground
}

const BAR = '▍'
// Columns of a card row taken by the right padding.
const ROW_CHROME = 1

const WIDE =
  /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6\u{1F300}-\u{1FAFF}\u{20000}-\u{3FFFD}]/u

const cellsOf = (text: string) => [...text].reduce((sum, char) => sum + (WIDE.test(char) ? 2 : 1), 0)

// Wraps `text` into lines of at most `width` cells: at spaces where it can, inside a word or between wide characters where it must. The bar is drawn as a glyph on each row, so the mod wraps the text itself to know the rows.
export function wrap(text: string, width: number): string[] {
  const lines: string[] = []
  for (const paragraph of text.split('\n')) {
    const tokens = paragraph.match(/ +|[\x21-\x7E]+|./gu) ?? []
    let line = ''
    let used = 0
    for (const token of tokens) {
      const size = cellsOf(token)
      if (used + size <= width) {
        line += token
        used += size
        continue
      }
      if (token.startsWith(' ')) {
        lines.push(line)
        line = ''
        used = 0
        continue
      }
      if (size <= width && used > 0) {
        lines.push(line.trimEnd())
        line = token
        used = size
        continue
      }
      for (const char of token) {
        const cells = cellsOf(char)
        if (used + cells > width && used > 0) {
          lines.push(line)
          line = ''
          used = 0
        }
        line += char
        used += cells
      }
    }
    lines.push(line.trimEnd())
  }
  return lines
}

export const register: Register = on => {
  on('config.set', async ($, e, next) => {
    const result = await next(e)
    if (e.key === 'theme') {
      themeBackground = undefined
      $.ui.invalidate('ui.render')
    }
    return result
  })

  on('ui.render', { component: 'UserMessage' }, async ($, e, next) => {
    // `$.session.load` works in the terminal alone.
    if (e.surface !== 'terminal' || !OWN_ORIGINS.has(e.props.origin.kind)) {
      return next(e)
    }
    const { Box, Button, Text } = $.ui.resolve(e)
    const uuid = e.requestId
    const text = e.props.text
    const { color, hover } = await background($)
    // A Button sizes to its content, so the card is given the row's width less the column the Button keeps at its left.
    const width = Math.max(ROW_CHROME + 1, (e.viewport?.columns ?? 80) - 1)
    const lines = wrap(text, width - ROW_CHROME)
    const scope = `prompt:${uuid}`
    const isOpen = (await read($, open)) === uuid
    // A Button cannot hold the engine's own row, so the prompt is drawn here as a card, which makes the whole row one press that shows the action row under it. The bar is laid over the column the card keeps at its left, where the terminal draws its own hover bar, so only one bar shows.
    return (
      <Box marginTop={1} flexDirection="column">
        <Button
          key={`open:${uuid}`}
          plain
          label={`Rewind, fork or copy: ${snippet(text)}`}
          onPress={() => update($, open, current => (current === uuid ? null : uuid))}
        >
          <Box
            key={`card:${uuid}`}
            flexDirection="column"
            width={width}
            backgroundColor={color}
            hover={{ scope, backgroundColor: hover }}
          >
            {lines.map(line => (
              // An empty Text takes no row, so a blank line is drawn as a space.
              <Text>{line === '' ? ' ' : line}</Text>
            ))}
          </Box>
        </Button>
        <Box position="absolute" top={0} left={0} flexDirection="column">
          {lines.map(() => (
            <Text color="claude" backgroundColor={color} hover={{ scope, backgroundColor: hover }}>
              {BAR}
            </Text>
          ))}
        </Box>
        {isOpen && (
          <Box flexDirection="row" paddingLeft={2}>
            <Button key={`rewind-action:${uuid}`} onPress={() => act($, 'rewind', uuid, text)}>
              Rewind
            </Button>
            <Box width={1} />
            <Button key={`fork-action:${uuid}`} onPress={() => act($, 'fork', uuid, text)}>
              Fork
            </Button>
            <Box width={1} />
            <Button key={`copy-action:${uuid}`} onPress={press => copy($, text, press.surface)}>
              Copy
            </Button>
            <Box width={1} />
            <Button key={`cancel-action:${uuid}`} dimColor onPress={() => update($, open, () => null)}>
              Cancel
            </Button>
          </Box>
        )}
      </Box>
    )
  })
}
