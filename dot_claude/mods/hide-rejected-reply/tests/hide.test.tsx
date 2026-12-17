import { expect, test } from 'claude-code/testing'

import { rejectedRows } from '../hooks/register'
import type { Entry } from '../hooks/register'

const assistant = (uuid: string, content: { type: string; text?: string }[]): Entry => ({
  type: 'assistant',
  uuid,
  message: { content },
})
const feedback = (uuid: string): Entry => ({
  type: 'user',
  uuid,
  isMeta: true,
  message: { content: 'Stop hook feedback:\nrewrite it' },
})

const TRANSCRIPT: Entry[] = [
  { type: 'user', uuid: 'u1', message: { content: 'question' } },
  assistant('a1', [{ type: 'text', text: 'checking' }]),
  assistant('a2', [{ type: 'tool_use' }]),
  { type: 'user', uuid: 'u2', message: { content: [{ type: 'tool_result' }] } },
  assistant('a3', [{ type: 'thinking' }]),
  assistant('a4', [{ type: 'text', text: 'answer' }]),
  { type: 'attachment', uuid: 'x1' },
  feedback('u3'),
  { type: 'system', uuid: 's1' },
  assistant('a5', [{ type: 'text', text: 'rewritten' }]),
]

test('a feedback row sends back the text rows after the last tool call', () => {
  expect(rejectedRows(TRANSCRIPT)).toEqual({ ids: ['a4'], tail: ['a5'] })
})

test('rows split across reads keep the pending tail', () => {
  const first = rejectedRows(TRANSCRIPT.slice(0, 6))
  expect(first.ids).toEqual([])
  expect(rejectedRows(TRANSCRIPT.slice(6), first.tail).ids).toEqual(['a4'])
})

test('a prompt or another meta row sends nothing back', () => {
  expect(
    rejectedRows([
      assistant('a1', [{ type: 'text', text: 'answer' }]),
      { type: 'user', uuid: 'u1', isMeta: true, message: { content: 'a reminder' } },
      feedback('u2'),
    ]).ids,
  ).toEqual([])
})

const ROW = (requestId: string) =>
  ({
    plugin: 'hide-rejected-reply',
    surface: 'terminal',
    component: 'AssistantMessage',
    requestId,
    props: { text: 'answer', isFirstOfReply: true },
  }) as const

test('a sent-back row draws folded and opens on a press; others draw as usual', async ($, on) => {
  const text = TRANSCRIPT.map(entry => JSON.stringify(entry)).join('\n') + '\n'
  const bytes = new TextEncoder().encode(text)
  on('session.info', () => ({ value: { transcriptPath: '/t.jsonl' } as never }))
  on('fs.stat', () => ({ value: { size: bytes.length } as never }))
  on('fs.read', (_, e) => {
    const slice = bytes.subarray(e.offset ?? 0)
    return { value: { base64: btoa(String.fromCharCode(...slice)) } as never }
  })
  // The timer fires once the draw that set it has returned, as the engine's does.
  on('clock.after', async () => {
    await new Promise(resolve => setTimeout(resolve, 10))
    return { value: undefined }
  })

  const folded = await $.ui.mount(ROW('a4'))
  expect((await folded.drawn()).type).toBe('engine')
  await new Promise(resolve => setTimeout(resolve, 50))
  await folded.unmount()

  const again = await $.ui.mount(ROW('a4'))
  expect(await again.find({ type: 'Text', text: /Sent back by a Stop hook \(click to show\)/ })).toBeDefined()
  await again.press({ key: 'toggle' })
  expect(await again.find({ type: 'Text', text: /click to hide/ })).toBeDefined()
  expect(await again.find({ type: 'engine' })).toBeDefined()
  await again.unmount()

  const other = await $.ui.mount(ROW('a5'))
  expect((await other.drawn()).type).toBe('engine')
  await other.unmount()
})
