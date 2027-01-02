import { homedir } from 'node:os'
import $ from 'tinyspawn'
import { command } from './sources.mjs'

export const installSkill = spec => $(command(spec), { cwd: homedir() })
