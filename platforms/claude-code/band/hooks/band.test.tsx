import { expect, test } from 'claude-code/testing'

const BAND = { plugin: 'clockify-band', component: 'AbovePrompt', props: { hasSurvey: false } } as const
const STATE = {
  on: true, why: 'autoStart linked', action: 'use', repo: 'koala', project: 'Koala Inspector', via: 'link',
  name: 'Fix login', ms: 65 * 60_000, running: true, track: null, override: null,
  projects: [{ id: 'k', name: 'Koala Inspector' }, { id: 'f', name: 'Finance' }],
}
const ok = (state: object) => ({ value: { exitCode: 0, stdout: JSON.stringify(state), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } as any })

test('a chip that opens into the full row, whose controls act through the launcher', async ($, on) => {
  const runs: string[][] = []
  const stored: Record<string, unknown> = {}
  on('env.get', () => ({ value: '/home/me' }))
  on('session.id', () => ({ value: 's1' }))
  on('store.set', (_, e: any) => { stored[e.key] = e.value; return { value: undefined } as any })
  on('process.run', (_, e) => {
    runs.push([...e.argv])
    const action = e.argv.slice(4)
    return ok(action[0] === 'off' ? { ...STATE, on: false } : action[0] === 'project' ? { ...STATE, project: 'Finance' } : STATE)
  })
  // /clockify-band hides, and showing it again refreshes before answering
  await $.command.run({ command: 'clockify-band' } as any)
  await $.command.run({ command: 'clockify-band' } as any)
  expect(runs[0]).toEqual(['/bin/sh', '/home/me/.clockify-agents/run.sh', 'session', 's1'])

  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface } as any)
    expect((await ui.find({ type: 'Button', key: 'open' }))?.props.label).toBe('1h05m Koala Inspector ▸')
    expect(await ui.find({ type: 'Button', key: 'toggle' })).toBeUndefined()
    if (surface === 'desktop') expect((await ui.find({ type: 'Svg' }))?.props.alt).toBe('Clockify: reporting')
    else expect((await ui.find({ type: 'Text', text: /◔/ }))?.text).toBe('◔')
    await ui.unmount()
  }

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' } as any)
  await ui.press({ key: 'open' })
  expect(stored.open).toBe(true)
  await ui.select({ key: 'project', value: 'f' })
  expect(runs.at(-1)?.slice(4)).toEqual(['project', 'f'])
  await ui.select({ key: 'project', value: 'none' })
  expect(runs.at(-1)?.slice(4)).toEqual(['project', 'none'])
  await ui.press({ key: 'toggle' })
  expect(runs.at(-1)?.slice(4)).toEqual(['off'])
  await ui.press({ key: 'close' })
  expect(stored.open).toBe(false)
  expect((await ui.find({ type: 'Button', key: 'open' }))?.props.label).toBe('Off · Koala Inspector ▸')
  await ui.press({ key: 'hide' })
  expect(stored.hidden).toBe(true)
  expect(await ui.find({ type: 'Button', key: 'open' })).toBeUndefined()
  await ui.unmount()
})

test('nothing is drawn before the first answer', async ($, on) => {
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' } as any)
  expect(await ui.find({ type: 'Button', key: 'open' })).toBeUndefined()
  await ui.unmount()
})
