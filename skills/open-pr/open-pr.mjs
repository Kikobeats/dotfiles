import { execFileSync } from 'node:child_process'

import { forgeOf, isPullRequestUrl, oneLine, remoteRepo } from '../review/lib.mjs'
import { failureLine, pullRequest, run } from '../review/review.mjs'
import { targetFileOf } from '../review/target-file.mjs'

const BROWSER_TIMEOUT_MS = 30_000

export const BROWSER_OPENER = process.platform === 'darwin' ? 'open' : 'xdg-open'

const tryTo = (fn, message) => {
  try {
    return { ok: true, value: fn() }
  } catch (error) {
    return { ok: false, message: `${message}: ${failureLine(error)}` }
  }
}

const urlOfCheckout = ({ target, checkout, pull }) => {
  const found = tryTo(checkout, 'not in a git checkout with an origin remote')
  if (!found.ok) return found
  const { tree, origin } = found.value
  const forge = forgeOf(remoteRepo(origin))
  if (!forge) return { ok: false, message: 'origin is not on github.com or gitlab.com' }
  const read = tryTo(() => pull({ forge, target, tree }).url, 'cannot read the pull request')
  if (read.ok && !isPullRequestUrl(read.value)) return { ok: false, message: `${forge} gave no pull request url` }
  return read
}

const pullRequestUrl = ({ target, checkout, pull }) => {
  if (target && isPullRequestUrl(target)) return { ok: true, value: target }
  return urlOfCheckout({ target, checkout, pull })
}

export const openPullRequest = ({ target = null, checkout, pull, browse }) => {
  const url = pullRequestUrl({ target, checkout, pull })
  if (!url.ok) return url
  const opened = tryTo(() => browse(url.value), `cannot open ${url.value}`)
  return opened.ok ? { ok: true, message: `Opened ${url.value}` } : opened
}

const currentCheckout = () => {
  const tree = run('git', ['rev-parse', '--show-toplevel'])
  return { tree, origin: run('git', ['remote', 'get-url', 'origin'], tree) }
}

const openInBrowser = url => execFileSync(BROWSER_OPENER, [url], { stdio: 'ignore', timeout: BROWSER_TIMEOUT_MS })

export const main = () => {
  const parsed = targetFileOf(process.argv)
  const result = parsed.ok
    ? openPullRequest({
        target: parsed.target,
        checkout: currentCheckout,
        pull: spec => pullRequest({ ...spec, runCommand: run }),
        browse: openInBrowser
      })
    : parsed
  if (result.ok) return console.log(result.message)
  console.log(`open-pr: ${oneLine(result.message)}`)
  process.exitCode = 1
}
