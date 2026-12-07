import { expect, test } from 'claude-code/testing'

const BAND = { plugin: 'clockify-band', component: 'AbovePrompt', props: { hasSurvey: false } } as const
const STATE = {
  on: true, why: 'autoStart linked', action: 'use', repo: 'koala', project: 'Koala Inspector', via: 'link',
  name: 'Fix login', ms: 65 * 60_000, running: true, track: null, override: null,
  projects: [{ id: 'k', name: 'Koala Inspector' }, { id: 'f', name: 'Finance' }],
}

test('the band shows the session and its buttons act through the launcher', async ($, on) => {
  const runs: string[][] = []
  on('env.get', () => ({ value: '/home/me' }))
  on('session.id', () => ({ value: 's1' }))
  on('process.run', (_, e) => {
    runs.push([...e.argv])
    const action = e.argv.slice(4)
    const next = action[0] === 'off' ? { ...STATE, on: false } : action[0] === 'project' ? { ...STATE, project: 'Finance' } : STATE
    return { value: { exitCode: 0, stdout: JSON.stringify(next), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } as any }
  })
  // /clockify-band hides the row, and showing it again refreshes before answering
  await $.command.run({ command: 'clockify-band' } as any)
  await $.command.run({ command: 'clockify-band' } as any)

  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface, props: { ...BAND.props } } as any)
    expect((await ui.find({ type: 'Text', text: /1h05m/ }))?.text).toBe('1h05m')
    await ui.unmount()
  }
  expect(runs[0]).toEqual(['/bin/sh', '/home/me/.clockify-agents/run.sh', 'session', 's1'])

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' } as any)
  await ui.select({ key: 'project', value: 'f' })
  expect(runs.at(-1)).toEqual(['/bin/sh', '/home/me/.clockify-agents/run.sh', 'session', 's1', 'project', 'f'])
  await ui.press({ key: 'toggle' })
  expect(runs.at(-1)?.slice(4)).toEqual(['off'])
  expect((await ui.find({ type: 'Text', text: /Clockify/ }))?.text).toContain('⏸')
  await ui.unmount()
})

test('nothing is drawn before the first answer', async ($, on) => {
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' } as any)
  expect(await ui.find({ type: 'Button', key: 'toggle' })).toBeUndefined()
  await ui.unmount()
})
