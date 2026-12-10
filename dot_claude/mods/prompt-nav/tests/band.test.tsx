import { expect, test } from 'claude-code/testing'

const BAND = {
  plugin: 'prompt-nav',
  component: 'AbovePrompt',
  requestId: 'band',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 40,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

const MESSAGES = [
  { role: 'user', text: 'first prompt', toolUses: [], uuid: 'u1' },
  { role: 'assistant', text: 'reply', toolUses: [], uuid: 'a1' },
  {
    role: 'user',
    text: '',
    toolUses: [],
    toolResults: [{ tool_use_id: 't', text: 'ok', isError: false }],
    uuid: 'u2',
  },
  {
    role: 'user',
    text: '<command-name>/clear</command-name>\n<command-args></command-args>',
    toolUses: [],
    uuid: 'u3',
  },
  {
    role: 'user',
    text: '<system-reminder>ctx</system-reminder>second\nprompt',
    toolUses: [],
    uuid: 'u4',
  },
  { role: 'user', text: '<task-notification>x</task-notification>', toolUses: [], uuid: 'u5' },
  { role: 'user', text: '右寄せにして', toolUses: [], uuid: 'u6' },
  { role: 'user', text: 'あ'.repeat(30), toolUses: [], uuid: 'u7' },
  { role: 'user', text: '<bash-input> ls -la</bash-input>', toolUses: [], uuid: 'u8' },
  {
    role: 'user',
    text: '<bash-stdout>(Bash completed with no output)</bash-stdout><bash-stderr></bash-stderr>',
    toolUses: [],
    uuid: 'u9',
  },
]

const cells = (text: string) =>
  [...text].reduce((sum, char) => sum + (/[\u3000-\u9FFF]/.test(char) ? 2 : 1), 0)

test('the band shows a bar per prompt the person sent', async ($, on) => {
  on('session.messages', () => ({ value: MESSAGES as never }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    const texts = (await ui.findAll({ type: 'Text' })).map(node => node.text.trim())
    expect(texts.filter(text => /^\d+\. /.test(text))).toEqual([
      '1. first prompt',
      '2. second prompt',
      '3. 右寄せにして',
      `4. ${'あ'.repeat(13)}…`,
      '5. ! ls -la',
    ])
    const previews = (await ui.findAll({ type: 'Text' })).filter(node =>
      /^ *\d+\. /.test(node.text),
    )
    for (const node of previews) expect(cells(node.text)).toBe(31)
    expect(previews[2]?.text.startsWith(' ')).toBe(true)
    for (const key of ['u1', 'u4', 'u8', 'bottom']) {
      expect(await ui.find({ key })).toBeDefined()
    }
    const bars = (await ui.findAll({ type: 'Text' })).filter(node => node.text === '▋')
    expect(bars.map(node => node.props.color)).toEqual([
      '#474a64',
      '#474a64',
      '#6a6f95',
      '#8e94c7',
      '#b1b9f9',
    ])
    for (const key of ['u2', 'u3', 'u9']) {
      expect(await ui.find({ key })).toBeUndefined()
    }
    await ui.unmount()
  }
})
