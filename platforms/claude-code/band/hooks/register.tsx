import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Clock } from '../types'

// The Clockify row above the prompt. All state and every change go through the clockify-agents
// launcher (~/.clockify-agents/run.sh session <id> ...), which prints the session's state as JSON.
const clock = atom({ plugin: 'clockify-band', key: 'clock' } as const, null, { shape: 'clock-1' })
const isHidden = atom({ plugin: 'clockify-band', key: 'isHidden' } as const, false)
const error = atom({ plugin: 'clockify-band', key: 'error' } as const, null)

const hm = (ms: number) => `${Math.floor(ms / 3_600_000)}h${String(Math.floor((ms % 3_600_000) / 60_000)).padStart(2, '0')}m`

let busy = false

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
    await update($, clock, () => JSON.parse(run.stdout) as Clock)
    await update($, error, () => null)
  } catch (err) {
    // A failed refresh only leaves the last state drawn; it must never become an unhandled rejection.
    await update($, error, () => String(err).slice(0, 200)).catch(() => undefined)
  } finally {
    busy = false
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({ name: 'clockify-band', description: 'Show or hide the Clockify row above the prompt' })
    void refresh($).catch(() => undefined)
    $.clock.every(30_000, () => refresh($))
    return started
  })

  on('command.run', { command: 'clockify-band' }, async $ => {
    const hidden = await update($, isHidden, h => !h)
    if (!hidden) await refresh($)
    return { text: hidden ? 'Clockify row hidden. /clockify-band shows it again.' : 'Clockify row shown.' }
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
    const err = await read($, error)
    const { Box, Button, Select, Text } = $.ui.resolve(e)

    if (!c) {
      if (!err) return next(e)
      return (
        <Box>
          <Text dimColor>Clockify: {err.includes('not set up') || err.includes('not found') ? 'not connected, run /clockify:setup' : err}</Text>
        </Box>
      )
    }

    const current = c.projects.find(p => p.name === c.project)
    const options = [
      ...(current ? [] : [{ value: '', label: c.action === 'ignore' ? 'repo ignored' : 'no project' }]),
      ...c.projects.map(p => ({ value: p.id, label: p.name })),
      { value: 'ignore', label: 'Do not log this session' },
    ]

    return (
      <Box flexDirection="row" gap={1}>
        <Text color={c.on ? (c.running ? 'green' : undefined) : undefined} dimColor={!c.on}>
          {c.on ? '⏱' : '⏸'} Clockify
        </Text>
        <Button
          key="toggle"
          label={c.on ? 'On' : 'Off'}
          onPress={() => void refresh($, [c.on ? 'off' : 'on'])}
        />
        <Select
          key="project"
          label="Project"
          options={options}
          value={current?.id ?? ''}
          onSelect={value => { if (value) void refresh($, ['project', value]) }}
        />
        {c.on && <Text>{hm(c.ms)}</Text>}
        {c.name && <Text dimColor>{c.name}</Text>}
        {c.on && c.action === 'hold' && <Text color="yellow">pick a project</Text>}
      </Box>
    )
  })
}
