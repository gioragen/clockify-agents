import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderChildren } from 'claude-code'

import type { Clock } from '../types'

// Clockify above the prompt, one row per session, never more than one line. Without a project: a picker (None first);
// picking one links an unlinked repo and starts this session. With a project: ▶ Start/■ Stop, ✕ (delete) while recording, the
// project as small helper text before the entry name, then the time at the right end. The project changes only
// when asked in chat (/clockify:link), never here. A down chevron, always last, collapses the row for this session only; /clockify-band shows it again. All state and every change go through the clockify-agents launcher:
// ~/.clockify-agents/run.sh session <id> [action...], which prints the session's state as JSON.
const clock = atom({ plugin: 'clockify-band', key: 'clock' } as const, null, { shape: 'clock-1' })
const isHidden = atom({ plugin: 'clockify-band', key: 'isHidden' } as const, false)
const error = atom({ plugin: 'clockify-band', key: 'error' } as const, null)
/** The clock, ticked every second while the entry is live, so the time counts up between refreshes. */
const now = atom({ plugin: 'clockify-band', key: 'now' } as const, 0)

const two = (n: number) => String(n).padStart(2, '0')
/** H:MM:SS, as Clockify's own timer shows it. */
const hms = (ms: number) => {
  const sec = Math.floor(Math.max(0, ms) / 1000)
  return `${Math.floor(sec / 3600)}:${two(Math.floor((sec % 3600) / 60))}:${two(sec % 60)}`
}
/** The entry's length now: what the last refresh said, plus the time since, while it is live. */
const elapsed = (c: Clock, t: number) => c.ms + (c.live && c.at && t > c.at ? t - c.at : 0)

/** Clockify's own logo mark, without its square; grey when the session is not reported. Terminal has no SVG. */
function mark(on: boolean) {
  const color = on ? '#03A9F4' : '#9AA0A6'
  return `<svg viewBox="10 9.5 28 29" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M30.8805 13.6731C31.7201 12.834 31.5393 11.4239 30.4306 10.9992C28.8834 10.4067 27.2035 10.082 25.4478 10.082C17.7554 10.082 11.5195 16.3142 11.5195 24.002C11.5195 31.6898 17.7554 37.922 25.4478 37.922C27.1927 37.922 28.8627 37.6014 30.4019 37.0158C31.5136 36.5928 31.6961 35.18 30.855 34.3394C30.31 33.7947 29.4851 33.6676 28.7537 33.9106C27.717 34.255 26.6082 34.4415 25.4559 34.4415C19.6866 34.4415 15.0097 29.7673 15.0097 24.0015C15.0097 18.2356 19.6866 13.5615 25.4559 13.5615C26.6166 13.5615 27.7331 13.7507 28.7761 14.0999C29.5081 14.345 30.3346 14.2186 30.8805 13.6731Z" fill="${color}"/><path d="M27.4276 24.082C27.4276 25.0484 26.6441 25.8319 25.6777 25.8319C24.7112 25.8319 23.9277 25.0484 23.9277 24.082C23.9277 23.1155 24.7112 22.332 25.6777 22.332C26.6441 22.332 27.4276 23.1155 27.4276 24.082Z" fill="${color}"/><path d="M28.5346 21.3947C27.9077 20.7671 27.9077 19.7496 28.5346 19.122L33.7558 13.8945C34.3826 13.2669 35.399 13.2669 36.0258 13.8945C36.6527 14.5222 36.6527 15.5397 36.0258 16.1673L30.8047 21.3947C30.1778 22.0224 29.1615 22.0224 28.5346 21.3947Z" fill="${color}"/><path d="M28.5346 26.6113C27.9077 27.2389 27.9077 28.2565 28.5346 28.8841L33.7558 34.1115C34.3826 34.7391 35.399 34.7391 36.0258 34.1115C36.6527 33.4839 36.6527 32.4663 36.0258 31.8387L30.8047 26.6113C30.1778 25.9837 29.1615 25.9837 28.5346 26.6113Z" fill="${color}"/></svg>`
}

/** The entry name as the row shows it: its first line, at most NAME_MAX characters, cut at a word with an ellipsis. */
const NAME_MAX = 40
export function short(name: string) {
  const line = name.split('\n')[0].trim()
  if (line.length <= NAME_MAX) return line
  const cut = line.slice(0, NAME_MAX - 1)
  const word = cut.lastIndexOf(' ')
  return `${(word > NAME_MAX / 2 ? cut.slice(0, word) : cut).trimEnd()}…`
}

/** A chevron pointing down, for the collapse button. */
const CHEVRON_DOWN = `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M6 9l6 6 6-6" stroke="#9AA0A6" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round"/></svg>`

/** The picker's options, for a session with no project yet: None first, then every project. */
function projectOptions(c: Clock) {
  return [{ value: 'none', label: 'None' }, ...c.projects.map(p => ({ value: p.id, label: p.name }))]
}

let busy = false
let ticking = false

/** Ticks `now` every second while the entry is live; started by the first refresh. */
function tick($: EngineInterface) {
  if (ticking) return
  ticking = true
  $.clock.every(1_000, () => {
    void (async () => {
      const c = await read($, clock)
      if (!c?.live) return
      const t = await $.clock.now()
      await update($, now, () => t)
    })().catch(() => undefined)
  })
}

/** Runs `run.sh session <id> [action...]` and stores the session state it prints. */
async function refresh($: EngineInterface, action: string[] = []) {
  if (busy && action.length === 0) return
  busy = true
  try {
    const home = await $.env.get('HOME')
    const id = await $.session.id()
    const run = await $.process.run(['/bin/sh', `${home}/.clockify-agents/run.sh`, 'session', id, ...action], { timeoutMs: 60_000 })
    if (run.exitCode !== 0) {
      await update($, error, () => (run.stderr.trim() || 'clockify-agents failed').slice(0, 200))
      return
    }
    const at = await $.clock.now().catch(() => 0)
    await update($, clock, () => ({ ...(JSON.parse(run.stdout) as Clock), at }))
    await update($, now, () => at)
    tick($)
    await update($, error, () => null)
  } catch (err) {
    // A failed refresh only leaves the last state drawn; it must never become an unhandled rejection.
    await update($, error, () => String(err).slice(0, 200)).catch(() => undefined)
  } finally {
    busy = false
  }
}

/** Hides or shows the row in this session. */
async function setHidden($: EngineInterface, hidden: boolean) {
  await update($, isHidden, () => hidden)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({ name: 'clockify-band', description: 'Show or hide Clockify above the prompt in this session' })
    void refresh($).catch(() => undefined)
    $.clock.every(30_000, () => refresh($))
    return started
  })

  on('command.run', { command: 'clockify-band' }, async $ => {
    const hidden = !(await read($, isHidden))
    await setHidden($, hidden)
    if (!hidden) await refresh($)
    return { text: hidden ? 'Clockify hidden. /clockify-band shows it again.' : 'Clockify shown above the prompt.' }
  })

  on('prompt.submit', async ($, e, next) => {
    const sent = await next(e)
    void refresh($).catch(() => undefined)
    return sent
  })

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    void refresh($).catch(() => undefined)
    return done
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey || (await read($, isHidden))) return next(e)
    const c = await read($, clock)
    const t = await read($, now)
    const err = await read($, error)
    const els = $.ui.resolve(e)
    const { Box, Button, Select, Text } = els

    if (!c) {
      if (!err) return next(e)
      return (
        <Box>
          <Text dimColor>Clockify: {err.includes('not found') ? 'not connected, run /clockify:setup' : err}</Text>
        </Box>
      )
    }

    // One line, always: every control keeps its size, the entry name gives way first (down to one character),
    // and the left part clips rather than wrap. The time sits at the right end, just left of the collapse button.
    const fixed = { flexShrink: 0 } as const
    // The terminal has no Svg: there the collapse button falls back to a glyph.
    const svg = e.surface !== 'terminal' && 'Svg' in els
    const hide = (
      <Box key="hide-cell" {...fixed} flexDirection="row" alignItems="center" alignSelf="center">
        <Button
          key="hide"
          label="Collapse"
          // In the apps an Svg makes the Button a card, which a desktop grows its button around: plain keeps it chrome-free,
          // so the chevron is no taller than the row's other controls.
          plain={svg || undefined}
          onPress={() => {
            void setHidden($, true)
            $.ui.toast('Clockify hidden in this session. /clockify-band brings it back.')
          }}
        >
          {svg
            // A flex Box around the image, so it is centered as a box rather than sat on a text baseline (which lifts it).
            ? (
              <Box flexDirection="row" alignItems="center" justifyContent="center">
                <els.Svg key="hide-icon" source={CHEVRON_DOWN} alt="Collapse" width={14} height={14} />
              </Box>
            )
            : '▾'}
        </Button>
      </Box>
    )
    const icon = svg
      ? <els.Svg key="icon" source={mark(c.on)} alt={c.on ? 'Clockify: reporting' : 'Clockify: not reported'} width={16} height={16} />
      : <Text key="icon" color={c.on ? 'cyan' : undefined} dimColor={!c.on}>◔</Text>

    const picker = (
      <Box key="project-cell" flexShrink={1} minWidth={0} overflow="hidden">
        <Select key="project" label="Project" options={projectOptions(c)} value="none" onSelect={value => void refresh($, ['project', value])} />
      </Box>
    )
    const row = (items: RenderChildren[], time?: RenderChildren) => (
      <Box flexDirection="row" flexWrap="nowrap" gap={1} alignItems="center" overflow="hidden">
        <Box flexDirection="row" flexWrap="nowrap" gap={1} alignItems="center" flexGrow={1} flexShrink={1} minWidth={0} overflow="hidden">
          {items}
        </Box>
        {time}
        {hide}
      </Box>
    )
    if (!c.project) return row([<Box key="icon-cell" {...fixed}>{icon}</Box>, picker])
    const entryTexts = [
      <Text key="project" size="caption" dimColor wrap="truncate-end" maxLines={1}>{c.project}</Text>,
      c.name && <Text key="name" dimColor={!c.on} wrap="truncate-end" maxLines={1}>{short(c.name)}</Text>,
    ]
    return row(
      [
        <Box key="icon-cell" {...fixed}>{icon}</Box>,
        <Box key="toggle-cell" {...fixed}>
          // The button follows the timer, not the setting: an auto-start shows Stop, an idle auto-stop shows Start.
          <Button key="toggle" label={c.live ? 'Stop' : 'Start'} onPress={() => void refresh($, [c.live ? 'stop' : 'start'])}>
            {c.live ? '■ ' : '▶ '}<Text size="caption">{c.live ? 'Stop' : 'Start'}</Text>
          </Button>
        </Box>,
        c.recording && (
          <Box key="cancel-cell" {...fixed}>
            <Button
              key="cancel"
              label="Delete recording"
              onPress={() => {
                void refresh($, ['cancel'])
                $.ui.toast('Recording deleted: nothing from it goes to Clockify.')
              }}
            >
              ✕
            </Button>
          </Box>
        ),
        // The entry, as a cell: the project as small helper text, then the name, on the row's one line so the row keeps
        // its height. Each is cut with an ellipsis; only this cell gives way, down to one character.
        <Box key="entry" flexDirection="row" alignItems="center" gap={1} flexShrink={1} minWidth={1} overflow="hidden">
          {entryTexts}
        </Box>,
      ],
      (c.ms > 0 || c.live) && (
        <Box key="time-cell" {...fixed}>
          <Text key="time" tabular dimColor={!c.on}>{hms(elapsed(c, t))}</Text>
        </Box>
      ),
    )
  })
}
