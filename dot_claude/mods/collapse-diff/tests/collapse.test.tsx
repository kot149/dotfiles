import { expect, test } from 'claude-code/testing'

const EDIT = {
  plugin: 'collapse-diff',
  surface: 'terminal',
  component: 'ToolResult',
  requestId: 'toolu_1',
  props: {
    tool_use_id: 'toolu_1',
    tool: 'Edit',
    isErrored: false,
    output: {
      filePath: '/tmp/a.txt',
      structuredPatch: [
        { oldStart: 1, oldLines: 2, newStart: 1, newLines: 3, lines: [' a', '-b', '+b2', '+c'] },
      ],
    },
  },
} as const

function engine(on: Parameters<Parameters<typeof test>[1]>[1]) {
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine diff</Text>
  })
}

test('an edit collapses to a summary and a click shows the diff', async ($, on) => {
  engine(on)
  const ui = await $.ui.mount(EDIT)

  expect((await ui.find({ type: 'Button', key: 'toggle' }))?.text).toBe(
    '▸ +2 -1 lines (click to show diff)',
  )
  expect(await ui.find({ type: 'Text', text: /engine diff/ })).toBeUndefined()

  await ui.press({ key: 'toggle' })
  expect((await ui.find({ type: 'Button', key: 'toggle' }))?.text).toBe(
    '▾ +2 -1 lines (click to hide diff)',
  )
  expect((await ui.find({ type: 'Text', text: /engine diff/ }))?.text).toBe('engine diff')

  await ui.press({ key: 'toggle' })
  expect(await ui.find({ type: 'Text', text: /engine diff/ })).toBeUndefined()
  await ui.unmount()
})

test('added counts are green and removed counts red', async $ => {
  const ui = await $.ui.mount(EDIT)
  expect((await ui.find({ type: 'Text', text: '+2' }))?.props.color).toBe('success')
  expect((await ui.find({ type: 'Text', text: ' -1' }))?.props.color).toBe('error')
  await ui.unmount()
})

test('a new file counts its lines', async $ => {
  const ui = await $.ui.mount({
    ...EDIT,
    props: {
      ...EDIT.props,
      tool: 'Write',
      output: { type: 'create', filePath: '/tmp/b.txt', content: 'x\ny\nz\n', structuredPatch: [] },
    },
  })
  expect((await ui.find({ type: 'Button', key: 'toggle' }))?.text).toBe(
    '▸ +3 lines (new file) (click to show diff)',
  )
  await ui.unmount()
})

test('other tools and the expanded view keep the engine drawing', async ($, on) => {
  engine(on)
  for (const props of [
    { ...EDIT.props, tool: 'Bash', output: { stdout: '', stderr: '' } },
    { ...EDIT.props, isExpanded: true },
    { ...EDIT.props, isErrored: true },
  ]) {
    const ui = await $.ui.mount({ ...EDIT, props })
    expect(await ui.find({ type: 'Button' })).toBeUndefined()
    expect((await ui.find({ type: 'Text', text: /engine diff/ }))?.text).toBe('engine diff')
    await ui.unmount()
  }
})
