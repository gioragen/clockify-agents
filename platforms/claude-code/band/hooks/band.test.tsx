import { expect, mock, test } from 'claude-code/testing'

const BAND = { plugin: 'clockify-band', component: 'AbovePrompt', props: { hasSurvey: false } } as const
const PROJECTS = [{ id: 'k', name: 'Koala Inspector' }, { id: 'f', name: 'Finance' }]
const LINKED = {
  on: true, why: 'autoStart', action: 'use', repo: 'koala', project: 'Koala Inspector', via: 'link',
  name: 'Fix login', ms: 65 * 60_000, live: true, running: true, recording: true, track: null, override: null, repoProject: 'Koala Inspector', projects: PROJECTS,
}
const UNLINKED = { ...LINKED, on: false, live: false, recording: false, why: 'no project', action: 'hold', project: null, via: null, ms: 0, repoProject: null }
type Option = { value: string; label: string }
const options = (el: any) => el?.props.options as Option[]
const ok = (state: object) => ({ value: { exitCode: 0, stdout: JSON.stringify(state), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } as any })

test('unlinked: a picker with None first; picking a project starts the session', async ($, on) => {
  const runs: string[][] = []
  let state: object = UNLINKED
  on('env.get', () => ({ value: '/home/me' }))
  on('session.id', () => ({ value: 's1' }))
  on('process.run', (_, e) => {
    runs.push([...e.argv])
    if (e.argv[4] === 'project') state = { ...LINKED, project: 'Finance', repoProject: 'Finance' }
    return ok(state)
  })
  await $.command.run({ command: 'clockify-band' } as any) // hide
  await $.command.run({ command: 'clockify-band' } as any) // show again, refreshing first
  expect(runs[0]).toEqual(['/bin/sh', '/home/me/.clockify-agents/run.sh', 'session', 's1'])

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' } as any)
  const select = await ui.find({ type: 'Select', key: 'project' })
  expect(select?.props.value).toBe('none')
  expect(options(select)[0]).toEqual({ value: 'none', label: 'None' })
  expect(await ui.find({ type: 'Button', key: 'toggle' })).toBeUndefined()
  await ui.select({ key: 'project', value: 'f' })
  expect(runs.at(-1)?.slice(4)).toEqual(['project', 'f'])
  expect((await ui.find({ type: 'Button', key: 'toggle' }))?.props.label).toBe('Stop')
  expect(await ui.find({ type: 'Select', key: 'project' })).toBeUndefined()
  // The project is small helper text before the entry name.
  expect((await ui.find({ type: 'Text', text: 'Finance' }))?.props.size).toBe('caption')
  await ui.unmount()
})

test('linked: Start/Stop, project as text, time and name; collapse hides it for this session', async ($, on) => {
  const runs: string[][] = []
  on('env.get', () => ({ value: '/home/me' }))
  on('session.id', () => ({ value: 's1' }))
  on('process.run', (_, e) => {
    runs.push([...e.argv])
    return ok(e.argv[4] === 'stop' ? { ...LINKED, on: false, live: false, why: 'stopped' } : LINKED)
  })
  await $.command.run({ command: 'clockify-band' } as any)
  await $.command.run({ command: 'clockify-band' } as any)

  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface } as any)
    expect((await ui.find({ type: 'Button', key: 'toggle' }))?.props.label).toBe('Stop')
    expect(await ui.find({ type: 'Select', key: 'project' })).toBeUndefined()
    expect((await ui.find({ type: 'Text', text: '1:05:00' }))?.text).toBe('1:05:00')
    if (surface === 'desktop') expect((await ui.find({ type: 'Svg' }))?.props.alt).toBe('Clockify: reporting')
    else expect((await ui.find({ type: 'Text', text: /◔/ }))?.text).toBe('◔')
    await ui.unmount()
  }

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' } as any)
  await ui.press({ key: 'toggle' })
  expect(runs.at(-1)?.slice(4)).toEqual(['stop'])
  expect((await ui.find({ type: 'Button', key: 'toggle' }))?.props.label).toBe('Start')
  await ui.press({ key: 'hide' })
  expect(await ui.find({ type: 'Button', key: 'toggle' })).toBeUndefined()
  await ui.unmount()
})

test('Delete drops the recording and stops; time then collapse end the one-line row', async ($, on) => {
  const runs: string[][] = []
  on('env.get', () => ({ value: '/home/me' }))
  on('session.id', () => ({ value: 's1' }))
  on('process.run', (_, e) => {
    runs.push([...e.argv])
    return ok(e.argv[4] === 'cancel' ? { ...LINKED, on: false, live: false, why: 'stopped', recording: false, ms: 0 } : LINKED)
  })
  await $.command.run({ command: 'clockify-band' } as any)
  await $.command.run({ command: 'clockify-band' } as any)

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' } as any)
  expect((await ui.find({ type: 'Svg' }))?.props.source).toContain('#03A9F4')
  const row = (await ui.drawn()) as any
  expect(row.props.flexWrap).toBe('nowrap')
  expect(row.children.length).toBe(3)
  expect((await ui.find({ type: 'Text', text: 'Fix login' }))?.props.maxLines).toBe(1)
  const entry = (await ui.find({ type: 'Box', key: 'entry' })) as any
  // Helper text and name share the row's one line, so the row keeps its height.
  expect(entry.props.flexDirection).toBe('row')
  expect(entry.children.length).toBe(2)
  expect((await ui.find({ type: 'Text', text: 'Koala Inspector' }))?.props.size).toBe('caption')
  expect(row.children[2].children[0].children[0].children[0].props.source).toContain('M6 9l6 6 6-6')
  expect(row.children[0].props.flexGrow).toBe(1)
  expect(row.children[1].props.key).toBe('time-cell')
  expect(row.children[1].props.flexShrink).toBe(0)
  expect(row.children[2].props.key).toBe('hide-cell')
  expect((await ui.find({ type: 'Button', key: 'hide' }))?.props.label).toBe('Collapse')
  expect((await ui.find({ type: 'Button', key: 'cancel' }))?.props.label).toBe('Delete recording')
  await ui.press({ key: 'cancel' })
  expect(runs.at(-1)?.slice(4)).toEqual(['cancel'])
  expect(await ui.find({ type: 'Button', key: 'cancel' })).toBeUndefined()
  expect((await ui.find({ type: 'Svg' }))?.props.source).toContain('#9AA0A6')
  expect((await ui.find({ type: 'Button', key: 'toggle' }))?.props.label).toBe('Start')
  await ui.unmount()
})

test('the time counts up every second while live', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  on('env.get', () => ({ value: '/home/me' }))
  on('session.id', () => ({ value: 's1' }))
  on('process.run', () => ok({ ...LINKED, live: true }))
  await $.command.run({ command: 'clockify-band' } as any)
  await $.command.run({ command: 'clockify-band' } as any)
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' } as any)
  expect((await ui.find({ type: 'Text', text: /^\d+:\d\d:\d\d$/ }))?.text).toBe('1:05:00')
  await clock.advance(3_000)
  expect((await ui.find({ type: 'Text', text: /^\d+:\d\d:\d\d$/ }))?.text).toBe('1:05:03')
  await ui.unmount()
})

test('nothing is drawn before the first answer', async ($, on) => {
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' } as any)
  expect(await ui.find({ type: 'Select', key: 'project' })).toBeUndefined()
  await ui.unmount()
})

test('the button follows the timer: an idle auto-stop shows Start, and Start runs it again', async ($, on) => {
  const runs: string[][] = []
  let state: object = { ...LINKED, live: false, recording: false } // reporting on, but idle: the timer stands
  on('env.get', () => ({ value: '/home/me' }))
  on('session.id', () => ({ value: 's1' }))
  on('process.run', (_, e) => {
    runs.push([...e.argv])
    if (e.argv[4] === 'start') state = LINKED
    return ok(state)
  })
  await $.command.run({ command: 'clockify-band' } as any)
  await $.command.run({ command: 'clockify-band' } as any)
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' } as any)
  expect((await ui.find({ type: 'Button', key: 'toggle' }))?.props.label).toBe('Start')
  await ui.press({ key: 'toggle' })
  expect(runs.at(-1)?.slice(4)).toEqual(['start'])
  expect((await ui.find({ type: 'Button', key: 'toggle' }))?.props.label).toBe('Stop')
  await ui.unmount()
})

test('a long entry name is cut short, at a word, with an ellipsis', async ($, on) => {
  const long = 'Make the button follow the timer, not the setting, in every session'
  on('env.get', () => ({ value: '/home/me' }))
  on('session.id', () => ({ value: 's1' }))
  on('process.run', () => ok({ ...LINKED, name: long }))
  await $.command.run({ command: 'clockify-band' } as any)
  await $.command.run({ command: 'clockify-band' } as any)
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' } as any)
  const name = (await ui.find({ type: 'Text', text: /^Make the/ }))?.text as string
  expect(name).toBe('Make the button follow the timer, not…')
  expect(name.length <= 40).toBe(true)
  expect(await ui.find({ type: 'Button', key: 'toggle' })).toBeDefined()
  // Every cell holds only its control: no stray text (a JSX comment once leaked into the toggle's cell).
  const row = (await ui.drawn()) as any
  const cells = row.children[0].children.filter(Boolean)
  for (const cell of cells.filter((c: any) => ['toggle-cell', 'cancel-cell', 'icon-cell'].includes(c.props.key))) expect(cell.children.length).toBe(1)
  await ui.unmount()
})
