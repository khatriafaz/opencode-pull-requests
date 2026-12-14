/**
 * GitHub pull request reads: summaries, detail, checks, activity, diffs, listings and the candidate pickers.
 *
 * Only the `GitHubClient` port is used, so a fake client drives every path in tests. Everything read is cached for a
 * short while (a diff for longer), concurrent identical reads share one request, and `fresh: true` refills.
 */
import { keyString, normalizeKey } from "../../key"
import { createInFlight, createTtlCache } from "../cache"
import { isPrError, PrError } from "../ports"
import type { Clock, GitHubClient, PrReads, ReadOptions } from "../ports"
import type {
  Candidate,
  ChecksSummary,
  DiffFile,
  PrActivity,
  PrDetail,
  PrDiff,
  PrKey,
  PrListPage,
  PrListQuery,
  PrSummary,
  RepoRef,
} from "../../types"
import { patchToFile, parseUnifiedDiff, type FilesApiFile } from "./diff"
import { toActivity, toChecksSummary, toDetail, toSummary } from "./normalize"
import type {
  RawActivity,
  RawCheckContext,
  RawDetail,
  RawLabel,
  RawRepository,
  RawSummary,
} from "./normalize"
import {
  ACTIVITY_DOCUMENT,
  CHECKS_DOCUMENT,
  DETAIL_DOCUMENT,
  FOR_BRANCH_DOCUMENT,
  LABEL_CANDIDATES_DOCUMENT,
  LIST_DOCUMENT,
  REVIEWER_CANDIDATES_DOCUMENT,
  VIEWED_FILES_DOCUMENT,
  keyVariables,
  repositoryName,
  repositoryOwner,
  summariesDocument,
  summariesVariables,
} from "./queries"

const READ_TTL_MS = 60_000
const DIFF_TTL_MS = 5 * 60_000
const CACHE_ENTRIES = 256
/** T3 batches aliased summary reads at 25 per request. */
const SUMMARY_BATCH_SIZE = 25
const DIFF_MAX_BYTES = 8 * 1024 * 1024
const DIFF_TIMEOUT_MS = 60_000
/** The files API drops patches on larger pages. */
const FILES_PAGE_SIZE = 30
const FILES_MAX_PAGES = 10
const VIEWED_MAX_PAGES = 5
const WORKFLOW_APPROVALS_PER_PAGE = 20
const LIST_DEFAULT_LIMIT = 30
const LIST_MAX_LIMIT = 100

const SYSTEM_CLOCK: Clock = { now: () => Date.now() }

/** The reads, wired to one GitHub client and one clock (injected in tests). */
export function createReads(deps: { client: GitHubClient; clock?: Clock }): PrReads {
  const client = deps.client
  const clock = deps.clock ?? SYSTEM_CLOCK
  const cache = createTtlCache<unknown>({ clock, maxEntries: CACHE_ENTRIES })
  const inFlight = createInFlight()
  const nowIso = () => new Date(clock.now()).toISOString()

  /**
   * Cache-first read. `fresh` skips the cache and refills it; errors are never stored, and concurrent callers of one
   * key share the single request.
   */
  const readValue = <T>(
    key: string,
    options: ReadOptions | undefined,
    ttlMs: number,
    load: () => Promise<T>,
  ): Promise<T> => {
    if (options?.fresh === true) {
      return load().then((value) => {
        cache.set(key, value, ttlMs)
        return value
      })
    }
    // SAFETY: every key is built by one method, so it can only hold that method's value type.
    const hit = cache.get(key) as T | undefined
    if (hit !== undefined) return Promise.resolve(hit)
    return inFlight.run(key, async () => {
      const value = await load()
      cache.set(key, value, ttlMs)
      return value
    })
  }

  const entryKey = (method: string, key: PrKey, variant = "") => `${method}|${keyString(key)}|${variant}`
  const identity = (key: PrKey) => keyString(key)
  const missing = (key: PrKey) => `Pull request ${key.repository}#${key.number} was not found on ${key.host}.`

  /** The summaries of many pull requests, grouped per host and 25 per request. Unreadable ones map to null. */
  const readSummaries = async (keys: readonly PrKey[]): Promise<Map<string, PrSummary | null>> => {
    const result = new Map<string, PrSummary | null>()
    const byHost = new Map<string, PrKey[]>()
    for (const key of keys) {
      const list = byHost.get(key.host) ?? []
      list.push(key)
      byHost.set(key.host, list)
    }
    for (const [host, hostKeys] of byHost) {
      for (let start = 0; start < hostKeys.length; start += SUMMARY_BATCH_SIZE) {
        const chunk = hostKeys.slice(start, start + SUMMARY_BATCH_SIZE)
        const targets = chunk.map((key) => ({
          owner: repositoryOwner(key.repository),
          name: repositoryName(key.repository),
          number: key.number,
        }))
        let data: SummaryResponse | null = null
        // The key is the sorted set of pull requests it reads, so two identical concurrent batches share one request.
        const batchKey = `summaries|${host}|${chunk.map(identity).sort().join(",")}`
        try {
          data = await inFlight.run(batchKey, () =>
            client.graphql<SummaryResponse | null>(host, summariesDocument(targets), summariesVariables(targets)),
          )
        } catch (error) {
          // A batch whose aliases all failed is a batch of pull requests this token cannot read, not a broken read.
          if (!(isPrError(error) && (error.type === "not_found" || error.type === "refused"))) throw error
        }
        chunk.forEach((key, index) => {
          const node = data?.[`p${index}`]?.pullRequest ?? null
          const value = node === null ? null : toSummary(key, node)
          if (value !== null) cache.set(entryKey("summary", key), value, READ_TTL_MS)
          result.set(identity(key), value)
        })
      }
    }
    return result
  }

  const summary = (key: PrKey, options?: ReadOptions): Promise<PrSummary> => {
    const normal = normalizeKey(key)
    return readValue(entryKey("summary", normal), options, READ_TTL_MS, async () => {
      const loaded = await readSummaries([normal])
      const value = loaded.get(identity(normal)) ?? null
      if (value === null) throw new PrError("not_found", missing(normal))
      return value
    })
  }

  const summaries = async (
    keys: readonly PrKey[],
    options?: ReadOptions,
  ): Promise<Map<string, PrSummary | null>> => {
    const result = new Map<string, PrSummary | null>()
    const pending: PrKey[] = []
    const seen = new Set<string>()
    for (const key of keys) {
      const normal = normalizeKey(key)
      const id = identity(normal)
      if (seen.has(id)) continue
      seen.add(id)
      result.set(id, null)
      if (options?.fresh === true) {
        pending.push(normal)
        continue
      }
      // SAFETY: summary entries are written by `readSummaries` with this shape.
      const hit = cache.get(entryKey("summary", normal)) as PrSummary | undefined
      if (hit === undefined) pending.push(normal)
      else result.set(id, hit)
    }
    if (pending.length === 0) return result
    const loaded = await readSummaries(pending)
    for (const [id, value] of loaded) result.set(id, value)
    return result
  }

  const detail = (key: PrKey, options?: ReadOptions): Promise<PrDetail> => {
    const normal = normalizeKey(key)
    return readValue(entryKey("detail", normal), options, READ_TTL_MS, async () => {
      const fetchedAt = nowIso()
      const data = await client.graphql<DetailResponse | null>(
        normal.host,
        DETAIL_DOCUMENT,
        keyVariables(normal),
      )
      const repository = data?.repository ?? null
      const node = repository?.pullRequest ?? null
      if (repository === null || node === null) throw new PrError("not_found", missing(normal))
      const [viewer, behindBy] = await Promise.all([
        client.viewer(normal.host).catch(() => null),
        readBehindBy(normal, node.baseRefName, node.headRefOid),
      ])
      return toDetail({ key: normal, raw: node, repository, viewer, behindBy, fetchedAt })
    })
  }

  const checks = (key: PrKey, options?: ReadOptions): Promise<ChecksSummary> => {
    const normal = normalizeKey(key)
    return readValue(entryKey("checks", normal), options, READ_TTL_MS, async () => {
      const data = await client.graphql<ChecksResponse | null>(
        normal.host,
        CHECKS_DOCUMENT,
        keyVariables(normal),
      )
      const node = data?.repository?.pullRequest ?? null
      if (node === null) throw new PrError("not_found", missing(normal))
      const contexts = node.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes ?? []
      const approvals = await readWorkflowApprovals(normal, node.headRefOid ?? "")
      return toChecksSummary(contexts, approvals)
    })
  }

  const activity = (key: PrKey, options?: ReadOptions): Promise<PrActivity> => {
    const normal = normalizeKey(key)
    return readValue(entryKey("activity", normal), options, READ_TTL_MS, async () => {
      const fetchedAt = nowIso()
      const data = await client.graphql<ActivityResponse | null>(
        normal.host,
        ACTIVITY_DOCUMENT,
        keyVariables(normal),
      )
      const node = data?.repository?.pullRequest ?? null
      if (node === null) throw new PrError("not_found", missing(normal))
      return toActivity({ key: normal, raw: node, fetchedAt })
    })
  }

  const diff = async (key: PrKey, commit: string | null, options?: ReadOptions): Promise<PrDiff> => {
    const normal = normalizeKey(key)
    const head = await summary(normal, options)
    const target = commit?.trim() || null
    const cachedDiff = readValue(
      entryKey("diff", normal, `${head.headSha}:${target ?? "pull-request"}`),
      options,
      DIFF_TTL_MS,
      async (): Promise<PrDiff> => {
        const fetchedAt = nowIso()
        const whole = target === null ? await readWholeDiff(normal) : await readCommitDiff(normal, target)
        if (target === null) await applyViewed(normal, whole.files)
        return {
          key: normal,
          commit: target,
          headSha: head.headSha,
          files: whole.files,
          truncated: whole.truncated,
          fetchedAt,
        }
      },
    )
    return cachedDiff
  }

  const list = (repo: RepoRef, query: PrListQuery, options?: ReadOptions): Promise<PrListPage> => {
    const target: RepoRef = {
      ...repo,
      host: repo.host.toLowerCase(),
      repository: repo.repository.toLowerCase(),
    }
    const limit = Math.min(LIST_MAX_LIMIT, Math.max(1, Math.floor(query.limit ?? LIST_DEFAULT_LIMIT)))
    const cacheKey = `list|${target.host}/${target.repository}|${JSON.stringify([
      query.state,
      query.involvement,
      query.text ?? "",
      query.cursor ?? null,
      limit,
    ])}`
    return readValue(cacheKey, options, READ_TTL_MS, async () => {
      const [data, viewer] = await Promise.all([
        client.graphql<ListResponse | null>(target.host, LIST_DOCUMENT, {
          q: listSearchQuery(target, query),
          first: limit,
          after: query.cursor ?? null,
        }),
        client.viewer(target.host).catch(() => null),
      ])
      const items: PrSummary[] = []
      for (const row of data?.search?.nodes ?? []) {
        if (row === null || row === undefined || row.__typename !== "PullRequest") continue
        const repository = (row.repository?.nameWithOwner ?? target.repository).toLowerCase()
        items.push(toSummary({ host: target.host, repository, number: row.number ?? 0 }, row))
      }
      const pageInfo = data?.search?.pageInfo ?? null
      return {
        repo: target,
        items,
        nextCursor: pageInfo?.hasNextPage === true ? pageInfo.endCursor ?? null : null,
        viewer,
      }
    })
  }

  const forBranch = async (repo: RepoRef, branch: string): Promise<PrSummary[]> => {
    const target: RepoRef = { ...repo, host: repo.host.toLowerCase(), repository: repo.repository.toLowerCase() }
    const data = await client.graphql<ForBranchResponse | null>(target.host, FOR_BRANCH_DOCUMENT, {
      owner: repositoryOwner(target.repository),
      name: repositoryName(target.repository),
      branch,
    })
    const items = (data?.repository?.pullRequests?.nodes ?? []).flatMap((row) => {
      if (row === null || row === undefined || row.isCrossRepository === true) return []
      return [toSummary({ host: target.host, repository: target.repository, number: row.number ?? 0 }, row)]
    })
    return items.sort(
      (left, right) =>
        (left.state === "open" ? 0 : 1) - (right.state === "open" ? 0 : 1) ||
        right.updatedAt.localeCompare(left.updatedAt),
    )
  }

  const labelCandidates = async (key: PrKey, search?: string): Promise<Candidate[]> => {
    const normal = normalizeKey(key)
    const data = await client.graphql<LabelResponse | null>(normal.host, LABEL_CANDIDATES_DOCUMENT, {
      owner: repositoryOwner(normal.repository),
      name: repositoryName(normal.repository),
      query: search?.trim() || null,
    })
    return (data?.repository?.labels?.nodes ?? []).flatMap((node) => {
      const name = node?.name?.trim()
      if (node === null || node === undefined || name === undefined || name.length === 0) return []
      return [{ id: name, label: name, color: node.color ?? null, detail: node.description ?? null }]
    })
  }

  const reviewerCandidates = async (key: PrKey, search?: string): Promise<Candidate[]> => {
    const normal = normalizeKey(key)
    const data = await client.graphql<ReviewerResponse | null>(
      normal.host,
      REVIEWER_CANDIDATES_DOCUMENT,
      {
        owner: repositoryOwner(normal.repository),
        name: repositoryName(normal.repository),
        number: normal.number,
        query: search?.trim() || null,
      },
    )
    const author = data?.repository?.pullRequest?.author?.login?.toLowerCase() ?? null
    return (data?.repository?.assignableUsers?.nodes ?? []).flatMap((node) => {
      const login = node?.login?.trim()
      if (node === null || node === undefined || login === undefined || login.length === 0) return []
      if (author !== null && login.toLowerCase() === author) return []
      return [
        {
          id: login,
          label: node.name?.trim() || login,
          detail: `@${login}`,
          avatarUrl: node.avatarUrl ?? null,
          kind: "user" as const,
        },
      ]
    })
  }

  // --- internals -----------------------------------------------------------------------------------------------------

  const repoPath = (key: PrKey) => {
    const owner = encodeURIComponent(repositoryOwner(key.repository))
    const name = encodeURIComponent(repositoryName(key.repository))
    return `/repos/${owner}/${name}`
  }
  const pullPath = (key: PrKey) => `${repoPath(key)}/pulls/${key.number}`

  /** How far the head is behind the base, from REST. Only a hint, so a refused comparison is null. */
  const readBehindBy = async (key: PrKey, base: string | null | undefined, head: string | null | undefined) => {
    if (!base || !head) return null
    try {
      const answer = await client.rest<{ behind_by?: unknown }>(key.host, {
        path: `${repoPath(key)}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`,
      })
      return typeof answer.data?.behind_by === "number" ? answer.data.behind_by : null
    } catch {
      return null
    }
  }

  /** Fork workflow runs waiting for a maintainer. Zero on any error: it decorates the checks, it is not a check. */
  const readWorkflowApprovals = async (key: PrKey, headSha: string): Promise<number> => {
    if (headSha.length === 0) return 0
    try {
      const answer = await client.rest<{ total_count?: number; workflow_runs?: readonly unknown[] }>(key.host, {
        path: `${repoPath(key)}/actions/runs`,
        query: { head_sha: headSha, status: "action_required", per_page: WORKFLOW_APPROVALS_PER_PAGE },
      })
      const runs = answer.data?.workflow_runs
      if (Array.isArray(runs)) return runs.length
      return typeof answer.data?.total_count === "number" ? answer.data.total_count : 0
    } catch {
      return 0
    }
  }

  const readPatch = (key: PrKey, path: string) =>
    client.restText(key.host, {
      path,
      accept: "application/vnd.github.diff",
      maxBytes: DIFF_MAX_BYTES,
      timeoutMs: DIFF_TIMEOUT_MS,
    })

  const readWholeDiff = async (key: PrKey): Promise<{ files: DiffFile[]; truncated: boolean }> => {
    try {
      return { files: parseUnifiedDiff(await readPatch(key, pullPath(key))), truncated: false }
    } catch (error) {
      if (!isOversized(error)) throw error
      return readDiffPages(key)
    }
  }

  const readCommitDiff = async (key: PrKey, commit: string): Promise<{ files: DiffFile[]; truncated: boolean }> => {
    const text = await readPatch(key, `${repoPath(key)}/commits/${encodeURIComponent(commit)}`)
    return { files: parseUnifiedDiff(text), truncated: false }
  }

  /** The files API fallback: 30 rows a page, ten pages, every patch reassembled into a `DiffFile`. */
  const readDiffPages = async (key: PrKey): Promise<{ files: DiffFile[]; truncated: boolean }> => {
    const files: DiffFile[] = []
    for (let page = 1; page <= FILES_MAX_PAGES; page++) {
      const answer = await client.rest<unknown>(key.host, {
        path: `${pullPath(key)}/files`,
        query: { per_page: FILES_PAGE_SIZE, page },
      })
      const rows = Array.isArray(answer.data) ? (answer.data as FilesApiFile[]) : []
      for (const row of rows) files.push(patchToFile(row))
      if (rows.length < FILES_PAGE_SIZE) return { files, truncated: false }
      if (page === FILES_MAX_PAGES) return { files, truncated: true }
    }
    return { files, truncated: true }
  }

  /** Which files the viewer has cleared. Cosmetic, so an unreadable answer leaves every file unviewed. */
  const applyViewed = async (key: PrKey, files: readonly DiffFile[]): Promise<void> => {
    const viewed = new Map<string, boolean>()
    try {
      let after: string | null = null
      for (let page = 0; page < VIEWED_MAX_PAGES; page++) {
        const data: ViewedResponse | null = await client.graphql<ViewedResponse | null>(
          key.host,
          VIEWED_FILES_DOCUMENT,
          {
            ...keyVariables(key),
            after,
          },
        )
        const connection: ViewedPage | null = data?.repository?.pullRequest?.files ?? null
        for (const node of connection?.nodes ?? []) {
          if (node?.path !== undefined && node.path !== null) {
            viewed.set(node.path, node.viewerViewedState?.toUpperCase() === "VIEWED")
          }
        }
        if (connection?.pageInfo?.hasNextPage !== true) break
        after = connection.pageInfo.endCursor ?? null
        if (after === null) break
      }
    } catch {
      // The diff itself is the read that matters.
    }
    for (const file of files) file.viewed = viewed.get(file.path) === true
  }

  return {
    summary,
    summaries,
    detail,
    activity,
    checks,
    diff,
    list,
    forBranch,
    labelCandidates,
    reviewerCandidates,
    invalidate(key) {
      const normal = normalizeKey(key)
      const id = `|${identity(normal)}|`
      // The repository's own pages go too: a merge or close changes a row that lives in a list page, and a branch
      // lookup made after a create or a merge must not answer from an older read.
      const pages = [
        `list|${normal.host}/${normal.repository}|`,
        `forBranch|${normal.host}/${normal.repository}|`,
      ]
      cache.deleteWhere((entry) => entry.includes(id) || pages.some((prefix) => entry.startsWith(prefix)))
    },
  }
}

// --- search ----------------------------------------------------------------------------------------------------------

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): packages/source-control-github/src/server/GitHubPullRequestApi.ts
/** The GitHub search query for one listing: repository, state, involvement, the user's text and the sort. */
export function listSearchQuery(repo: RepoRef, query: PrListQuery): string {
  const parts = [`repo:${repo.repository}`, "is:pr"]
  if (query.state === "open") parts.push("is:open")
  else if (query.state === "closed") parts.push("is:closed", "is:unmerged")
  else if (query.state === "merged") parts.push("is:merged")
  if (query.involvement === "authored") parts.push("author:@me")
  else if (query.involvement === "reviewing") parts.push("review-requested:@me")
  const text = toSearchQualifiers((query.text ?? "").trim())
  if (text.length > 0) parts.push(text)
  parts.push("sort:updated-desc")
  return parts.join(" ")
}

/** `checks:` is the panel's spelling; GitHub's search calls it `status:`. Everything else passes through. */
function toSearchQualifiers(text: string): string {
  return text.replace(/\bchecks:(failing|passing|pending)\b/g, (_, value: string) => {
    if (value === "failing") return "status:failure"
    if (value === "passing") return "status:success"
    return "status:pending"
  })
}

// --- raw responses ---------------------------------------------------------------------------------------------------

interface SummaryAlias {
  pullRequest?: RawSummary | null
}

type SummaryResponse = Record<string, SummaryAlias | null>

interface DetailRepository extends RawRepository {
  pullRequest?: RawDetail | null
}

interface DetailResponse {
  repository?: DetailRepository | null
}

interface RawCheckContexts {
  nodes?: readonly (RawCheckContext | null)[] | null
}

interface RawCheckRollup {
  contexts?: RawCheckContexts | null
}

interface RawCheckCommit {
  statusCheckRollup?: RawCheckRollup | null
}

interface ChecksResponse {
  repository?: {
    pullRequest?: {
      headRefOid?: string | null
      commits?: { nodes?: readonly ({ commit?: RawCheckCommit | null } | null)[] | null } | null
    } | null
  } | null
}

interface ActivityResponse {
  repository?: { pullRequest?: RawActivity | null } | null
}

interface RawListRow extends RawSummary {
  __typename?: string | null
  repository?: { nameWithOwner?: string | null } | null
}

interface ListResponse {
  search?: {
    pageInfo?: { hasNextPage?: boolean | null; endCursor?: string | null } | null
    nodes?: readonly (RawListRow | null)[] | null
  } | null
}

interface ForBranchResponse {
  repository?: { pullRequests?: { nodes?: readonly (RawSummary | null)[] | null } | null } | null
}

interface LabelResponse {
  repository?: { labels?: { nodes?: readonly (RawLabel | null)[] | null } | null } | null
}

interface ReviewerResponse {
  repository?: {
    assignableUsers?: {
      nodes?: readonly ({ login?: string | null; name?: string | null; avatarUrl?: string | null } | null)[] | null
    } | null
    pullRequest?: { author?: { login?: string | null } | null } | null
  } | null
}

interface ViewedPage {
  pageInfo?: { hasNextPage?: boolean | null; endCursor?: string | null } | null
  nodes?: readonly ({ path?: string | null; viewerViewedState?: string | null } | null)[] | null
}

interface ViewedResponse {
  repository?: { pullRequest?: { files?: ViewedPage | null } | null } | null
}

// --- helpers ---------------------------------------------------------------------------------------------------------

/**
 * A diff the host refused because it is too big: our own byte cap, or GitHub's 406/422 for a patch over its limit.
 * Anything else (auth, network, permissions) is a real failure and is rethrown.
 */
function isOversized(error: unknown): boolean {
  if (!isPrError(error)) return false
  if (error.type === "failed") {
    if (error.data.tooLarge === true) return true
    return /too large|maxbytes|response too (?:large|big)/i.test(error.message)
  }
  if (error.type === "refused") {
    const status = error.data.status
    if (status === 406 || status === 422) return true
    return /diff (?:is )?too large|too many files|exceeded the maximum/i.test(error.message)
  }
  return false
}
