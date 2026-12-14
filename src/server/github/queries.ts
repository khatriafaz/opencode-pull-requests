/**
 * GraphQL documents and variables for the pull request reads. Kept apart from parsing so a document can be read (and
 * changed) without touching the mapping code.
 */
import type { PrKey } from "../../types"
import { normalizeKey } from "../../key"

/** One pull request addressed inside a batched document. */
export interface SummaryTarget {
  owner: string
  name: string
  number: number
}

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): packages/source-control-github/src/server/pullRequestReads.graphql
// `Actor` is an interface: `name` only exists on `User`, and `__typename` is what tells a bot from a person.
export const ACTOR_FRAGMENT = `
fragment PrActor on Actor {
  __typename
  login
  avatarUrl
  ... on User {
    name
  }
}`

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): packages/source-control-github/src/server/pullRequestBatches.graphql
// The list row, the link snapshot and the detail all start from these fields, so one fragment keeps them in step.
export const SUMMARY_FRAGMENT = `
fragment PrSummaryFields on PullRequest {
  number
  title
  url
  state
  isDraft
  author {
    ...PrActor
  }
  headRefName
  baseRefName
  headRefOid
  headRepository {
    nameWithOwner
  }
  isCrossRepository
  createdAt
  updatedAt
  closedAt
  mergedAt
  additions
  deletions
  changedFiles
  comments {
    totalCount
  }
  reviewThreads {
    totalCount
  }
  labels(first: 20) {
    nodes {
      name
      color
      description
    }
  }
  commits(last: 1) {
    totalCount
    nodes {
      commit {
        statusCheckRollup {
          state
        }
      }
    }
  }
  reviewDecision
  mergeable
}`

/**
 * One request for many pull requests, one alias per pull request, so a missing one fails only its own slice.
 * The caller keeps batches at 25 (T3's batch size).
 */
export function summariesDocument(targets: readonly SummaryTarget[]): string {
  const declared: string[] = []
  const selections: string[] = []
  targets.forEach((_, index) => {
    declared.push(`$owner${index}: String!`, `$name${index}: String!`, `$number${index}: Int!`)
    selections.push(`  p${index}: repository(owner: $owner${index}, name: $name${index}) {
    pullRequest(number: $number${index}) {
      ...PrSummaryFields
    }
  }`)
  })
  return `query PrSummaries(${declared.join(", ")}) {
${selections.join("\n")}
}
${ACTOR_FRAGMENT}
${SUMMARY_FRAGMENT}`
}

/** Variables for `summariesDocument`. */
export function summariesVariables(targets: readonly SummaryTarget[]): Record<string, string | number> {
  const variables: Record<string, string | number> = {}
  targets.forEach((target, index) => {
    variables[`owner${index}`] = target.owner
    variables[`name${index}`] = target.name
    variables[`number${index}`] = target.number
  })
  return variables
}

/** Everything `PrDetail` needs: the pull request, the repository's merge settings, and the viewer's standing. */
export const DETAIL_DOCUMENT = `query PrDetail($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    url
    isPrivate
    defaultBranchRef {
      name
    }
    mergeCommitAllowed
    squashMergeAllowed
    rebaseMergeAllowed
    deleteBranchOnMerge
    viewerPermission
    pullRequest(number: $number) {
      ...PrSummaryFields
      id
      body
      maintainerCanModify
      headRef {
        id
      }
      headRepository {
        viewerPermission
      }
      autoMergeRequest {
        mergeMethod
      }
      reviewRequests(first: 100) {
        nodes {
          requestedReviewer {
            ...PrRequestedReviewer
          }
        }
      }
      latestReviews(first: 50) {
        nodes {
          state
          author {
            ...PrActor
          }
          commit {
            oid
          }
        }
      }
      viewerCanUpdate
      viewerCanUpdateBranch
      viewerCanMergeAsAdmin
      viewerCanDeleteHeadRef
      viewerDidAuthor
    }
  }
}
${ACTOR_FRAGMENT}
fragment PrRequestedReviewer on RequestedReviewer {
  __typename
  ... on User {
    login
    name
    avatarUrl
  }
  ... on Bot {
    login
    avatarUrl
  }
  ... on Team {
    slug
    name
    avatarUrl
  }
}
${SUMMARY_FRAGMENT}`

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): packages/source-control-github/src/server/pullRequestReads.graphql
// `isRequired` names its pull request by number; both context kinds answer it.
export const CHECKS_DOCUMENT = `query PrChecks($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      headRefOid
      commits(last: 1) {
        nodes {
          commit {
            statusCheckRollup {
              contexts(first: 100) {
                nodes {
                  __typename
                  ... on CheckRun {
                    name
                    status
                    conclusion
                    detailsUrl
                    startedAt
                    completedAt
                    isRequired(pullRequestNumber: $number)
                    checkSuite {
                      workflowRun {
                        workflow {
                          name
                        }
                      }
                    }
                  }
                  ... on StatusContext {
                    context
                    state
                    targetUrl
                    createdAt
                    isRequired(pullRequestNumber: $number)
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}`

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): packages/source-control-github/src/server/pullRequestReviews.graphql
// The conversation, one page each: issue comments, reviews, review threads with their comments, and the commits.
export const ACTIVITY_DOCUMENT = `query PrActivity($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      comments(first: 100) {
        pageInfo {
          hasNextPage
        }
        nodes {
          ...PrIssueComment
        }
      }
      reviews(first: 100) {
        pageInfo {
          hasNextPage
        }
        nodes {
          ...PrReview
        }
      }
      reviewThreads(first: 100) {
        pageInfo {
          hasNextPage
        }
        nodes {
          id
          path
          line
          startLine
          diffSide
          isResolved
          isOutdated
          viewerCanResolve
          viewerCanReply
          comments(first: 50) {
            pageInfo {
              hasNextPage
            }
            nodes {
              ...PrThreadComment
            }
          }
        }
      }
      commits(first: 250) {
        pageInfo {
          hasNextPage
        }
        nodes {
          commit {
            ...PrCommitFields
          }
        }
      }
    }
  }
}
${ACTOR_FRAGMENT}
fragment PrReactions on Reactable {
  reactionGroups {
    content
    viewerHasReacted
    reactors {
      totalCount
    }
  }
}
fragment PrIssueComment on IssueComment {
  id
  databaseId
  body
  createdAt
  lastEditedAt
  url
  viewerCanUpdate
  author {
    ...PrActor
  }
  ...PrReactions
}
fragment PrReview on PullRequestReview {
  # databaseId is deprecated (2024-07-01) but still resolves; fullDatabaseId is the replacement if it ever goes.
  id
  databaseId
  body
  state
  submittedAt
  lastEditedAt
  url
  viewerCanUpdate
  commit {
    oid
  }
  author {
    ...PrActor
  }
  ...PrReactions
}
fragment PrThreadComment on PullRequestReviewComment {
  # Deprecated like the review's, still resolves; see PrReview.
  id
  databaseId
  body
  createdAt
  lastEditedAt
  url
  viewerCanUpdate
  diffHunk
  author {
    ...PrActor
  }
  ...PrReactions
}
fragment PrCommitFields on Commit {
  oid
  messageHeadline
  message
  committedDate
  url
  authors(first: 1) {
    nodes {
      name
      avatarUrl
      user {
        login
      }
    }
  }
  statusCheckRollup {
    state
  }
}`

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): packages/source-control-github/src/server/pullRequestListings.graphql
// One search, one repository: the qualifiers live in the query string, the rows are the ordinary summary.
export const LIST_DOCUMENT = `query PrList($q: String!, $first: Int!, $after: String) {
  search(query: $q, type: ISSUE, first: $first, after: $after) {
    pageInfo {
      hasNextPage
      endCursor
    }
    nodes {
      __typename
      ... on PullRequest {
        ...PrSummaryFields
        repository {
          nameWithOwner
        }
      }
    }
  }
}
${ACTOR_FRAGMENT}
${SUMMARY_FRAGMENT}`

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): packages/source-control-github/src/server/sourceControlProvider.graphql
/** The pull requests whose head is one branch, newest first. */
export const FOR_BRANCH_DOCUMENT = `query PrForBranch($owner: String!, $name: String!, $branch: String!) {
  repository(owner: $owner, name: $name) {
    pullRequests(headRefName: $branch, first: 10, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes {
        ...PrSummaryFields
      }
    }
  }
}
${ACTOR_FRAGMENT}
${SUMMARY_FRAGMENT}`

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): packages/source-control-github/src/server/pullRequestReads.graphql
/** Repository labels, narrowed by what the user typed. */
export const LABEL_CANDIDATES_DOCUMENT = `query PrLabelCandidates($owner: String!, $name: String!, $query: String) {
  repository(owner: $owner, name: $name) {
    labels(first: 50, query: $query) {
      nodes {
        name
        color
        description
      }
    }
  }
}`

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): packages/source-control-github/src/server/pullRequestReads.graphql
/** Who a review may be asked of: everyone GitHub would offer, and the author to leave out. */
export const REVIEWER_CANDIDATES_DOCUMENT = `query PrReviewerCandidates(
  $owner: String!
  $name: String!
  $number: Int!
  $query: String
) {
  repository(owner: $owner, name: $name) {
    assignableUsers(first: 50, query: $query) {
      nodes {
        login
        name
        avatarUrl
      }
    }
    pullRequest(number: $number) {
      author {
        login
      }
    }
  }
}`

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): packages/source-control-github/src/server/pullRequestReads.graphql
/** Which files the viewer has cleared. REST carries no viewed state, so it is a second read. */
export const VIEWED_FILES_DOCUMENT = `query PrFilesViewed(
  $owner: String!
  $name: String!
  $number: Int!
  $after: String
) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      files(first: 100, after: $after) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          path
          viewerViewedState
        }
      }
    }
  }
}`

/** Variables addressing one pull request. */
export function keyVariables(key: PrKey): Record<string, string | number> {
  const normal = normalizeKey(key)
  const [owner, name] = splitRepo(normal.repository)
  return { owner, name, number: normal.number }
}

/** `owner` half of a `owner/name` repository. */
export function repositoryOwner(repository: string): string {
  return splitRepo(repository)[0]
}

/** `name` half of a `owner/name` repository. */
export function repositoryName(repository: string): string {
  return splitRepo(repository)[1]
}

function splitRepo(repository: string): [string, string] {
  const at = repository.indexOf("/")
  return at < 0 ? [repository, ""] : [repository.slice(0, at), repository.slice(at + 1)]
}
