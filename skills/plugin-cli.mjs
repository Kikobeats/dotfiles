const BINARY_NOT_FOUND = 'ENOENT'

export const isMissingBinary = error => error.code === BINARY_NOT_FOUND

const firstLine = text => text?.trim().split('\n')[0]

export const reasonOf = error =>
  firstLine(error.stderr) || firstLine(error.message) || String(error)

export const ensureMarketplace = async ({ run, binary, refresh, add }) => {
  try {
    await run(binary, refresh)
  } catch (refreshError) {
    if (isMissingBinary(refreshError)) throw refreshError
    try {
      await run(binary, add)
    } catch (addError) {
      if (isMissingBinary(addError)) throw addError
      throw new Error(`refresh failed: ${reasonOf(refreshError)}; add failed: ${reasonOf(addError)}`)
    }
  }
}
