import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Clock } from '../types'

// Clockify above the prompt: a small chip (`◔ 1h12m Koala ▸`) that opens into the full row
// (On/Off, project picker, entry name) and closes again; ✕ hides it. Open and hidden are remembered
// across sessions. All state and every change go through the clockify-agents launcher:
// ~/.clockify-agents/run.sh session <id> [action...], which prints the session's state as JSON.
const clock = atom({ plugin: 'clockify-band', key: 'clock' } as const, null, { shape: 'clock-1' })
const isHidden = atom({ plugin: 'clockify-band', key: 'isHidden' } as const, false)
const isOpen = atom({ plugin: 'clockify-band', key: 'isOpen' } as const, false)
const error = atom({ plugin: 'clockify-band', key: 'error' } as const, null)

const hm = (ms: number) => `${Math.floor(ms / 3_600_000)}h${String(Math.floor((ms % 3_600_000) / 60_000)).padStart(2, '0')}m`

/** The chip's words: time and project when reported, or why not. */
function chipLabel(c: Clock) {
  if (c.on) return `${hm(c.ms)} ${c.project ?? c.repo} ▸`
  return c.project ? `Off · ${c.project} ▸` : 'No project ▸'
}

/** A clock-ring mark in Clockify's blue (grey when the session is not reported). Terminal has no SVG. */
function mark(on: boolean) {
  const color = on ? '#03A9F4' : '#9AA0A6'
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="M11.7 4.3A5.2 5.2 0 1 0 11.7 11.7" fill="none" stroke="${color}" stroke-width="2.4" stroke-linecap="round"/><circle cx="8" cy="8" r="1.9" fill="${color}"/></svg>`
}

/** The picker's options: None, then every project. None means this session is not reported. */
function projectOptions(c: Clock) {
  const current = c.projects.find(p => p.name === c.project)
  return {
    value: current?.id ?? 'none',
    options: [{ value: 'none', label: 'None' }, ...c.projects.map(p => ({ value: p.id, label: p.name }))],
  }
}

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

/** Opens or closes the full row, remembered across sessions. */
async function setOpen($: EngineInterface, open: boolean) {
  await update($, isOpen, () => open)
  await $.store.set('open', open)
}

/** Hides or shows the whole thing, remembered across sessions. */
async function setHidden($: EngineInterface, hidden: boolean) {
  await update($, isHidden, () => hidden)
  await $.store.set('hidden', hidden)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({ name: 'clockify-band', description: 'Show or hide Clockify above the prompt' })
    const hidden = (await $.store.get('hidden')) === true
    const open = (await $.store.get('open')) === true
    await update($, isHidden, () => hidden)
    await update($, isOpen, () => open)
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
    const err = await read($, error)
    const open = await read($, isOpen)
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

    const hide = (
      <Button
        key="hide"
        label="✕"
        onPress={() => {
          void setHidden($, true)
          $.ui.toast('Clockify hidden. /clockify-band brings it back.')
        }}
      />
    )
    const icon = e.surface !== 'terminal' && 'Svg' in els
      ? <els.Svg source={mark(c.on)} alt={c.on ? 'Clockify: reporting' : 'Clockify: not reported'} width={14} height={14} />
      : <Text color={c.on ? 'cyan' : undefined} dimColor={!c.on}>◔</Text>

    if (!open) {
      return (
        <Box flexDirection="row" gap={1}>
          {icon}
          <Button key="open" label={chipLabel(c)} onPress={() => void setOpen($, true)} />
          {hide}
        </Box>
      )
    }

    const pick = projectOptions(c)
    return (
      <Box flexDirection="row" gap={1}>
        {icon}
        <Button key="toggle" label={c.on ? 'On' : 'Off'} onPress={() => void refresh($, [c.on ? 'off' : 'on'])} />
        <Select
          key="project"
          label="Project"
          options={pick.options}
          value={pick.value}
          onSelect={value => void refresh($, ['project', value])}
        />
        {c.on && <Text>{hm(c.ms)}</Text>}
        {c.name && <Text dimColor>{c.name}</Text>}
        <Button key="close" label="◂" onPress={() => void setOpen($, false)} />
        {hide}
      </Box>
    )
  })
}
