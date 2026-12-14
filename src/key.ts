import type { PrDisplayState, PrKey, PrState } from "./types"

/** Lower-cases host and repository, so identity is case-insensitive like the host's. */
export function normalizeKey(key: PrKey): PrKey {
  return { host: key.host.toLowerCase(), repository: key.repository.toLowerCase(), number: key.number }
}

/** `github.com/owner/name#12`. Stable id for maps, storage keys and tab ids. */
export function keyString(key: PrKey): string {
  const normal = normalizeKey(key)
  return `${normal.host}/${normal.repository}#${normal.number}`
}

/** Inverse of `keyString`. Returns undefined for anything else. */
export function parseKeyString(value: string): PrKey | undefined {
  const match = /^([^/\s]+)\/([^/\s]+\/[^/#\s]+)#(\d+)$/.exec(value)
  if (!match) return undefined
  const number = Number(match[3])
  if (!Number.isSafeInteger(number) || number <= 0) return undefined
  return normalizeKey({ host: match[1]!, repository: match[2]!, number })
}

export function sameKey(a: PrKey, b: PrKey): boolean {
  return keyString(a) === keyString(b)
}

/** Browser URL of a pull request. */
export function prUrl(key: PrKey): string {
  const normal = normalizeKey(key)
  return `https://${normal.host}/${normal.repository}/pull/${normal.number}`
}

/** Draft wins over open. */
export function displayState(input: { state: PrState; isDraft: boolean }): PrDisplayState {
  if (input.state === "open" && input.isDraft) return "draft"
  return input.state
}
