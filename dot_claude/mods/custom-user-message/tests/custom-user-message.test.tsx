import { expect, test } from 'claude-code/testing'

const row = (uuid: string, kind: 'composer' | 'task-notification', text: string) =>
  ({
    plugin: 'custom-user-message',
    component: 'UserMessage',
    requestId: uuid,
    props: { text, origin: { kind }, isExpanded: true },
  }) as const

const BY_UUID = [
  { role: 'user', text: 'again', toolUses: [], uuid: 'u1' },
  { role: 'assistant', text: 'reply', toolUses: [], uuid: 'a1' },
  { role: 'user', text: 'again', toolUses: [], uuid: 'u2' },
  { role: 'assistant', text: 'reply', toolUses: [], uuid: 'a2' },
]
const BY_HANDLE = [
  { role: 'user', text: 'again', toolUses: [], handle: 'h1' },
  { role: 'assistant', text: 'reply', toolUses: [], handle: 'h2' },
  { role: 'user', text: 'again', toolUses: [], handle: 'h3' },
  { role: 'assistant', text: 'reply', toolUses: [], handle: 'h4' },
]

test('only the person’s prompts in the terminal get the button', async $ => {
  const ui = await $.ui.mount({ ...row('u1', 'composer', 'hi'), surface: 'terminal' })
  expect(await ui.find({ key: 'open:u1' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'hi' })).toBeDefined()
  await ui.unmount()

  const note = await $.ui.mount({ ...row('n1', 'task-notification', 'done'), surface: 'terminal' })
  expect(await note.find({ key: 'open:n1' })).toBeUndefined()
  await note.unmount()

  const desktop = await $.ui.mount({ ...row('u1', 'composer', 'hi'), surface: 'desktop' })
  expect(await desktop.find({ key: 'open:u1' })).toBeUndefined()
  await desktop.unmount()
})

for (const [theme, color] of [
  ['dark', 'rgb(55, 55, 55)'],
  ['light', 'rgb(240, 240, 240)'],
  ['light-daltonized', 'rgb(220, 220, 220)'],
  ['dark-ansi', 'blackBright'],
  ['auto', 'rgb(55, 55, 55)'],
] as const) {
  test(`the ${theme} theme draws the ${color} background`, async ($, on) => {
    on('config.list', () => ({
      value: [{ key: 'theme', label: 'Theme', kind: 'choice', value: theme, isLocked: false }] as never,
    }))
    const ui = await $.ui.mount({ ...row('u1', 'composer', 'hi'), surface: 'terminal' })
    const boxes = await ui.findAll({ type: 'Box' })
    expect(boxes.some(box => (box.props as { backgroundColor?: string }).backgroundColor === color)).toBe(true)
    await ui.unmount()
  })
}

test('the card spans the row’s width less the Button’s left column', async $ => {
  const ui = await $.ui.mount({
    ...row('u1', 'composer', 'hi'),
    surface: 'terminal',
    viewport: { columns: 40, rows: 20 },
  })
  const card = await ui.find({ key: 'card:u1' })
  expect((card?.props as { width?: number } | undefined)?.width).toBe(39)
  await ui.unmount()
})

for (const [answer, uuid, expected] of [
  ['Rewind', 'u2', { id: 's1', messages: ['h1', 'h2'] }],
  ['Fork', 'u2', { messages: ['h1', 'h2'] }],
  ['Fork', 'u1', { messages: [] }],
] as const) {
  // Only core answers a load with `{ id }`, so the test vetoes it and checks what was asked for.
  test(`${answer} at ${uuid} keeps the rows ahead of the pressed prompt`, async ($, on) => {
    const loads: unknown[] = []
    const toasts: string[] = []
    on('session.messages', (_, e) => ({
      value: ('id' in e && e.id !== undefined ? BY_HANDLE : BY_UUID) as never,
    }))
    on('session.id', () => ({ value: 's1' }) as never)
    on('session.load', (_, e) => {
      loads.push({
        ...(e.id === undefined ? {} : { id: e.id }),
        messages: e.messages?.map(message => message.handle),
      })
      return { skip: 'vetoed' }
    })
    on('ui.toast', (_, e) => {
      toasts.push(e.text)
      return { value: undefined } as never
    })

    const ui = await $.ui.mount({ ...row(uuid, 'composer', 'again'), surface: 'terminal' })
    expect(await ui.find({ key: `${answer.toLowerCase()}-action:${uuid}` })).toBeUndefined()
    await ui.press({ key: `open:${uuid}` })
    await ui.press({ key: `${answer.toLowerCase()}-action:${uuid}` })
    expect(loads).toEqual([expected])
    expect(await ui.find({ key: `${answer.toLowerCase()}-action:${uuid}` })).toBeUndefined()
    expect(toasts).toEqual([`Cannot ${answer.toLowerCase()}: vetoed`])
    await ui.unmount()
  })
}

test('Rewind at the first prompt is refused before loading', async ($, on) => {
  const toasts: string[] = []
  let loaded = false
  on('session.messages', (_, e) => ({
    value: ('id' in e && e.id !== undefined ? BY_HANDLE : BY_UUID) as never,
  }))
  on('session.id', () => ({ value: 's1' }) as never)
  on('session.load', () => {
    loaded = true
    return { skip: 'vetoed' }
  })
  on('ui.toast', (_, e) => {
    toasts.push(e.text)
    return { value: undefined } as never
  })

  const ui = await $.ui.mount({ ...row('u1', 'composer', 'again'), surface: 'terminal' })
  await ui.press({ key: 'open:u1' })
  await ui.press({ key: 'rewind-action:u1' })
  expect(loaded).toBe(false)
  expect(toasts).toEqual(['Cannot rewind to the first prompt: use /clear'])
  await ui.unmount()
})

test('a long prompt wraps inside the card with the bar on every row', async $ => {
  const text = 'word '.repeat(12).trim()
  const ui = await $.ui.mount({
    ...row('u1', 'composer', text),
    surface: 'terminal',
    viewport: { columns: 24, rows: 20 },
  })
  const bars = (await ui.findAll({ type: 'Text' })).filter(node => node.text === '▍')
  // 23 columns less 1 of chrome leaves 22: three lines of words.
  expect(bars.length).toBe(3)
  await ui.unmount()
})

test('blank lines in a prompt keep their rows', async $ => {
  const ui = await $.ui.mount({ ...row('u1', 'composer', 'a\n\n\nb'), surface: 'terminal' })
  const texts = (await ui.findAll({ type: 'Text' })).filter(node => node.text !== '▍')
  expect(texts.map(node => node.text)).toEqual(['a', ' ', ' ', 'b'])
  await ui.unmount()
})

test('Copy puts the whole prompt on the clipboard and hides the action row', async ($, on) => {
  const copies: string[] = []
  const toasts: string[] = []
  on('ui.copy', (_, e) => {
    copies.push(e.text)
    return { value: { isCopied: true } } as never
  })
  on('ui.toast', (_, e) => {
    toasts.push(e.text)
    return { value: undefined } as never
  })

  const ui = await $.ui.mount({ ...row('u1', 'composer', 'a\n\nb'), surface: 'terminal' })
  await ui.press({ key: 'open:u1' })
  await ui.press({ key: 'copy-action:u1' })
  expect(copies).toEqual(['a\n\nb'])
  expect(toasts).toEqual(['Copied the prompt'])
  expect(await ui.find({ key: 'copy-action:u1' })).toBeUndefined()
  await ui.unmount()
})

test('pressing the card again or Cancel hides the action row', async $ => {
  const ui = await $.ui.mount({ ...row('u1', 'composer', 'hi'), surface: 'terminal' })
  await ui.press({ key: 'open:u1' })
  expect(await ui.find({ key: 'fork-action:u1' })).toBeDefined()
  await ui.press({ key: 'cancel-action:u1' })
  expect(await ui.find({ key: 'fork-action:u1' })).toBeUndefined()
  await ui.press({ key: 'open:u1' })
  await ui.press({ key: 'open:u1' })
  expect(await ui.find({ key: 'fork-action:u1' })).toBeUndefined()
  await ui.unmount()
})
