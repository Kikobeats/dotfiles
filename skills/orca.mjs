import $ from 'tinyspawn'
import { isMissingBinary, reasonOf } from './plugin-cli.mjs'

export const ORCA_SKILLS = ['orca-cli']

const SKILL_FLAGS = skills => skills.flatMap(skill => ['--skill', skill])

export const installArgs = skills => ['skills', 'install', ...SKILL_FLAGS(skills), '--json']

const forceCommand = skills => ['orca', 'skills', 'install', ...SKILL_FLAGS(skills), '--force'].join(' ')

const parseJson = text => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

const isReport = value => Array.isArray(value?.summary?.skills)

const firstLine = text => text?.trim().split('\n')[0] || 'no output'

const describe = ({ summary, notInstalled = [] }, skills) => {
  const lines = summary.skills.map(({ name, line }) => `${name}: ${line}`)
  const problems = [
    !summary.ok && `exit code ${summary.exitCode}`,
    summary.leftAloneCount > 0 &&
      `${summary.leftAloneCount} location(s) left alone, run \`${forceCommand(skills)}\` to replace them`,
    notInstalled.length > 0 && `not installed: ${notInstalled.join(', ')}`
  ].filter(Boolean)
  return { output: lines.join(' · '), warning: problems.join('; ') }
}

const fromFailure = (error, skills) => {
  const output = parseJson(error.stdout)
  if (isReport(output)) return { status: 'failed', ...describe(output, skills) }
  return { status: 'failed', warning: output?.error?.message ?? reasonOf(error) }
}

export const installOrca = async ({ run = $, skills = ORCA_SKILLS } = {}) => {
  try {
    const { stdout } = await run('orca', installArgs(skills))
    const report = parseJson(stdout)
    if (!isReport(report)) return { status: 'failed', warning: `unexpected output: ${firstLine(stdout)}` }
    return { status: 'installed', ...describe(report, skills) }
  } catch (error) {
    if (isMissingBinary(error)) return { status: 'skipped', output: 'skipped, orca not on PATH' }
    return fromFailure(error, skills)
  }
}

export const installOrcaSkills = async ({ setOutput, setWarning }) => {
  const { output, warning } = await installOrca()
  if (output) setOutput(output)
  if (warning) setWarning(warning)
}
