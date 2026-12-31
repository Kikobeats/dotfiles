import $ from 'tinyspawn'
import { existsSync } from 'fs'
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

export const installModsWith = async (run, dir) => {
  try {
    await run('claude', ['plugin', 'marketplace', 'add', dir])
    for (const mod of MODS) await run('claude', ['plugin', 'install', `${mod}@${MARKETPLACE}`])
    return { status: `installed ${MODS.join(', ')} from ${dir}` }
  } catch (error) {
    if (isMissingBinary(error)) return { status: 'skipped, claude not on PATH' }
    return { status: 'failed', error }
  }
}

export const installMods = async ({ setOutput, setWarning }) => {
  const marketplace = await marketplaceDir()
  if (!marketplace.ok) {
    setWarning(`skipped: ${marketplace.dir} has no mods yet; get them into the main checkout (merge and pull), then run the install again`)
    return
  }
  const { status, error } = await installModsWith($, marketplace.dir)
  if (error) setWarning(reasonOf(error))
  setOutput(status)
}
