import $ from 'tinyspawn'
import { existsSync, readFileSync } from 'fs'
import { dirname, join } from 'path'
import { isMissingBinary, reasonOf } from './plugin-cli.mjs'

export const MARKETPLACE = 'kikobeats-mods'
export const MODS = ['open-pr', 'orca-mail', 'orca-tabs', 'pending-panel']

const REPO_DIR = join(import.meta.dirname, '..')
const MARKETPLACE_FILE = join('.claude-plugin', 'marketplace.json')

const mainCheckoutOf = async repoDir => {
  try {
    const { stdout } = await $('git', ['-C', repoDir, 'rev-parse', '--path-format=absolute', '--git-common-dir'])
    return dirname(stdout.trim())
  } catch {
    return repoDir
  }
}

export const marketplaceDir = async (repoDir = REPO_DIR) => {
  const mods = join(await mainCheckoutOf(repoDir), 'mods')
  return existsSync(join(mods, MARKETPLACE_FILE)) ? { ok: true, dir: mods } : { ok: false, dir: mods }
}

export const listedMods = dir => {
  const { plugins = [] } = JSON.parse(readFileSync(join(dir, MARKETPLACE_FILE), 'utf8'))
  return MODS.filter(mod => plugins.some(plugin => plugin.name === mod))
}

export const installModsWith = async (run, dir, mods = MODS) => {
  try {
    await run('claude', ['plugin', 'marketplace', 'add', dir])
    for (const mod of mods) await run('claude', ['plugin', 'install', `${mod}@${MARKETPLACE}`])
    return { status: `installed ${mods.join(', ')} from ${dir}` }
  } catch (error) {
    if (isMissingBinary(error)) return { status: 'skipped, claude not on PATH' }
    return { status: 'failed', error }
  }
}

export const installMods = async ({ setOutput, setWarning }, { run = $, repoDir } = {}) => {
  const marketplace = await marketplaceDir(repoDir)
  if (!marketplace.ok) {
    setWarning(`skipped: ${marketplace.dir} has no mods yet; get them into the main checkout (merge and pull), then run the install again`)
    return
  }
  const mods = listedMods(marketplace.dir)
  const missing = MODS.filter(mod => !mods.includes(mod))
  const { status, error } = await installModsWith(run, marketplace.dir, mods)
  if (error) setWarning(reasonOf(error))
  else if (missing.length > 0) setWarning(`${marketplace.dir} lacks ${missing.join(', ')}; update the main checkout, then run the install again`)
  setOutput(status)
}
