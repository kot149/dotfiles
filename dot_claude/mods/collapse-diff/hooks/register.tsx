import { atom, memberOf, read, update } from 'claude-code'
import type { Register } from 'claude-code'

const TOOLS = new Set(['Edit', 'Write', 'MultiEdit'])

const isOpen = atom({ plugin: 'collapse-diff', key: 'isOpen' } as const, false)

type Hunk = { lines: string[] }
type FileResult = {
  type?: 'create' | 'update'
  content?: string
  structuredPatch?: Hunk[]
}
type Summary = { added: number; removed: number; isNew: boolean }

function summarize(output: unknown): Summary {
  const result = (output ?? {}) as FileResult
  if (result.type === 'create' && typeof result.content === 'string') {
    const lines = result.content.split('\n')
    if (lines.at(-1) === '') lines.pop()
    return { added: lines.length, removed: 0, isNew: true }
  }
  let added = 0
  let removed = 0
  for (const hunk of result.structuredPatch ?? []) {
    for (const line of hunk.lines) {
      if (line.startsWith('+')) added += 1
      else if (line.startsWith('-')) removed += 1
    }
  }
  return { added, removed, isNew: false }
}

export const register: Register = on => {
  on('ui.render', { component: 'ToolResult' }, async ($, e, next) => {
    const props = e.props as {
      tool: string
      output: unknown
      isErrored: boolean
      isExpanded?: boolean
    }
    if (!TOOLS.has(props.tool) || props.isErrored || props.isExpanded) {
      return next(e)
    }

    const open = memberOf(isOpen, e)
    const { Box, Button, Text } = $.ui.resolve(e)
    const toggle = () => update($, open, value => !value)
    const { added, removed, isNew } = summarize(props.output)
    const isOpenNow = await read($, open)

    const row = (
      <Button key="toggle" plain onPress={toggle}>
        <Text dimColor>{isOpenNow ? '▾ ' : '▸ '}</Text>
        <Text color="success">{`+${added}`}</Text>
        {isNew ? null : <Text color="error">{` -${removed}`}</Text>}
        <Text dimColor>
          {` lines${isNew ? ' (new file)' : ''} (click to ${isOpenNow ? 'hide' : 'show'} diff)`}
        </Text>
      </Button>
    )

    if (!isOpenNow) {
      return row
    }

    return (
      <Box flexDirection="column">
        {row}
        {await next(e)}
      </Box>
    )
  })
}
