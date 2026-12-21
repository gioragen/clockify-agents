/** One session's Clockify state, as `run.sh session <id>` prints it. */
export type Clock = {
  on: boolean
  why: string
  action: 'use' | 'hold' | 'ignore'
  repo: string
  project: string | null
  via: string | null
  name: string | null
  ms: number
  /** The entry grows with the clock right now. */
  live?: boolean
  /** When the band fetched this state (ms since the epoch). */
  at?: number
  running: boolean
  /** An entry is being recorded now, so it can be cancelled. */
  recording?: boolean
  track: boolean | null
  override: string | null
  repoProject: string | null
  projects: { id: string; name: string }[]
}

declare module 'claude-code' {
  interface PluginState {
    'clockify-band': { clock: Shaped<Clock | null>; isHidden: boolean; error: string | null; now: number }
  }
}
