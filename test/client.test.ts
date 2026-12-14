import { describe, expect, it } from "bun:test"
import { createGitHubClient } from "../src/server/github/client"
import { createTokenProvider } from "../src/server/github/auth"
import { PrError } from "../src/server/ports"
import type { Clock, FetchLike, TokenProvider } from "../src/server/ports"

/** A clock the test moves by hand, so no TTL depends on real time. */
const makeClock = (start = 1_700_000_000_000): Clock & { advance(ms: number): void } => {
  let now = start
  return {
    now: () => now,
    advance: (ms) => {
      now += ms
    },
  }
}

interface Sent {
  url: string
  method: string
  headers: Record<string, string>
  body?: string
}

interface Reply {
  status: number
  headers?: Record<string, string>
  body?: string
}

/** A scripted `fetch`: records the request and answers from a queue; a missing answer is an empty 200. */
const makeFetch = (replies: Reply[] = []) => {
  const sent: Sent[] = []
  const fetch: FetchLike = async (url, init) => {
    sent.push({ url, method: init.method, headers: init.headers, body: init.body })
    const reply = replies.length > 1 ? replies.shift()! : (replies[0] ?? { status: 200, body: "{}" })
    return {
      status: reply.status,
      headers: { get: (name: string) => reply.headers?.[name.toLowerCase()] ?? null },
      text: async () => reply.body ?? "",
    }
  }
  return { fetch, sent }
}

/** A token provider that hands out a scripted token per `get`; `invalidate` moves to the next one. */
const makeTokens = (sequence: readonly (string | null)[]) => {
  const invalidated: string[] = []
  let index = 0
  const at = (position: number) => {
    const entry = sequence[Math.min(position, sequence.length - 1)]
    return entry === null || entry === undefined ? null : { token: entry, source: "env" as const }
  }
  const provider: TokenProvider = {
    async get() {
      return at(index)
    },
    invalidate(host) {
      invalidated.push(host)
      index += 1
    },
  }
  return { provider, invalidated }
}

const isPrError = (value: unknown): value is PrError => value instanceof PrError

/** Runs a call expected to fail and returns the `PrError` so its type and data can be read. */
const failure = async (call: () => Promise<unknown>): Promise<PrError> => {
  try {
    await call()
  } catch (error) {
    if (isPrError(error)) return error
    throw error
  }
  throw new Error("expected the call to fail")
}

/** Lets pending microtasks run; nothing here waits on a timer. */
const flush = async (rounds = 40) => {
  for (let index = 0; index < rounds; index++) await Promise.resolve()
}

describe("createGitHubClient — REST URLs and headers", () => {
  it("reads github.com through the REST root and skips undefined query values", async () => {
    const { fetch, sent } = makeFetch([{ status: 200, body: '{"ok":true}' }])
    const client = createGitHubClient({ tokens: makeTokens(["t"]).provider, fetch })

    const answer = await client.rest("github.com", {
      path: "/repos/octo/widgets/pulls/1",
      query: { state: "open", per_page: 10, draft: true, cursor: undefined },
    })

    expect(sent[0]!.url).toBe("https://api.github.com/repos/octo/widgets/pulls/1?state=open&per_page=10&draft=true")
    expect(sent[0]!.method).toBe("GET")
    expect(sent[0]!.headers).toEqual({
      Authorization: "Bearer t",
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "opencode-pull-requests",
    })
    expect(answer).toEqual({ status: 200, data: { ok: true }, headers: {} })
  })

  it("uses the enterprise roots for any other host", async () => {
    const { fetch, sent } = makeFetch([
      { status: 200, body: "{}" },
      { status: 200, body: '{"data":{"viewer":{"login":"octo"}}}' },
    ])
    const client = createGitHubClient({ tokens: makeTokens(["t"]).provider, fetch })

    await client.rest("ghe.example.com", { path: "user" })
    await client.graphql("ghe.example.com", "query { viewer { login } }")

    expect(sent[0]!.url).toBe("https://ghe.example.com/api/v3/user")
    expect(sent[1]!.url).toBe("https://ghe.example.com/api/graphql")
  })

  it("sends a JSON body and the content type only when there is one", async () => {
    const { fetch, sent } = makeFetch([{ status: 201, body: "{}" }])
    const client = createGitHubClient({ tokens: makeTokens(["t"]).provider, fetch })

    await client.rest("github.com", { method: "POST", path: "/x", body: { body: "hi" } })

    expect(sent[0]!.method).toBe("POST")
    expect(sent[0]!.headers["Content-Type"]).toBe("application/json")
    expect(sent[0]!.body).toBe('{"body":"hi"}')
  })

  it("honours the accept override", async () => {
    const { fetch, sent } = makeFetch([{ status: 200, body: "diff" }])
    const client = createGitHubClient({ tokens: makeTokens(["t"]).provider, fetch })

    expect(await client.restText("github.com", { path: "/x", accept: "application/vnd.github.v3.diff" })).toBe("diff")
    expect(sent[0]!.headers.Accept).toBe("application/vnd.github.v3.diff")
  })

  it("returns null for an empty body", async () => {
    const { fetch } = makeFetch([{ status: 204, body: "" }])
    const client = createGitHubClient({ tokens: makeTokens(["t"]).provider, fetch })

    expect((await client.rest("github.com", { path: "/x" })).data).toBeNull()
  })
})

describe("createGitHubClient — credentials", () => {
  it("refuses without a token, before any request is sent", async () => {
    const { fetch, sent } = makeFetch()
    const client = createGitHubClient({ tokens: makeTokens([null]).provider, fetch })

    const error = await failure(() => client.rest("github.com", { path: "/x" }))
    expect(error.type).toBe("not_authenticated")
    expect(error.message).toBe("Sign in to GitHub: run `gh auth login`, or set GH_TOKEN.")
    expect(sent).toHaveLength(0)
  })

  it("refuses a host that is not a bare hostname before any request", async () => {
    const { fetch, sent } = makeFetch()
    const client = createGitHubClient({ tokens: makeTokens(["t"]).provider, fetch })

    for (const host of ["github.com/repos", "user@github.com", "attacker.test:notaport", "github.com."]) {
      const error = await failure(() => client.rest(host, { path: "/x" }))
      expect(error.type).toBe("refused")
    }
    expect(sent).toHaveLength(0)
  })

  it("sends nothing to a host the token provider does not trust", async () => {
    const { fetch, sent } = makeFetch()
    const tokenCalls: string[] = []
    const tokens = createTokenProvider({
      exec: async (command, args) => {
        tokenCalls.push([command, ...args].join(" "))
        return { ok: true, code: 0, stdout: "leak", stderr: "" }
      },
      env: { GH_HOST: "ghe.example.com", GH_ENTERPRISE_TOKEN: "work", GH_TOKEN: "personal" },
      clock: makeClock(),
    })
    const client = createGitHubClient({ tokens, fetch })

    const error = await failure(() => client.rest("ghe.example.com.attacker.test", { path: "/x" }))
    expect(error.type).toBe("not_authenticated")
    const graphqlError = await failure(() => client.graphql("attacker.test", "query { viewer { login } }"))
    expect(graphqlError.type).toBe("not_authenticated")
    expect(sent).toHaveLength(0)
    expect(tokenCalls).toHaveLength(0)
  })

  it("drops the token and retries once after a 401", async () => {
    const { fetch, sent } = makeFetch([
      { status: 401, body: '{"message":"Bad credentials"}' },
      { status: 200, body: '{"ok":true}' },
    ])
    const tokens = makeTokens(["stale", "fresh"])
    const client = createGitHubClient({ tokens: tokens.provider, fetch })

    expect(await client.rest("github.com", { path: "/x" })).toEqual({ status: 200, data: { ok: true }, headers: {} })
    expect(tokens.invalidated).toEqual(["github.com"])
    expect(sent).toHaveLength(2)
    expect(sent[1]!.headers.Authorization).toBe("Bearer fresh")
  })

  it("forgets the cached viewer after a 401, so a new account is noticed", async () => {
    const { fetch, sent } = makeFetch([
      { status: 200, body: '{"data":{"viewer":{"login":"octo"}}}' },
      { status: 401, body: '{"message":"Bad credentials"}' },
      { status: 200, body: '{"ok":true}' },
      { status: 200, body: '{"data":{"viewer":{"login":"other"}}}' },
    ])
    const tokens = makeTokens(["stale", "fresh"])
    const client = createGitHubClient({ tokens: tokens.provider, fetch })

    expect(await client.viewer("github.com")).toBe("octo")
    await client.rest("github.com", { path: "/x" })
    expect(await client.viewer("github.com")).toBe("other")
    expect(sent).toHaveLength(4)
  })

  it("gives up when the second attempt is refused too", async () => {
    const { fetch, sent } = makeFetch([{ status: 401 }, { status: 401 }])
    const client = createGitHubClient({ tokens: makeTokens(["a", "b"]).provider, fetch })

    const error = await failure(() => client.rest("github.com", { path: "/x" }))
    expect(error.type).toBe("not_authenticated")
    expect(sent).toHaveLength(2)
  })
})

describe("createGitHubClient — failures", () => {
  it("maps an exhausted quota with a reset time to rate_limited", async () => {
    const clock = makeClock()
    const reset = Math.floor(clock.now() / 1000) + 300
    const { fetch } = makeFetch([
      { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(reset) }, body: "{}" },
    ])
    const client = createGitHubClient({ tokens: makeTokens(["t"]).provider, fetch, clock })

    const error = await failure(() => client.rest("github.com", { path: "/x" }))
    expect(error.type).toBe("rate_limited")
    expect(error.data.retryAt).toBe(new Date(reset * 1000).toISOString())
    expect(error.message).toContain("rate limit")
  })

  it("maps retry-after seconds to rate_limited", async () => {
    const clock = makeClock()
    const { fetch } = makeFetch([{ status: 429, headers: { "retry-after": "120" }, body: "{}" }])
    const client = createGitHubClient({ tokens: makeTokens(["t"]).provider, fetch, clock })

    const error = await failure(() => client.rest("github.com", { path: "/x" }))
    expect(error.type).toBe("rate_limited")
    expect(error.data.retryAt).toBe(new Date(clock.now() + 120_000).toISOString())
  })

  it("maps 404 to not_found", async () => {
    const { fetch } = makeFetch([{ status: 404, body: "" }])
    const client = createGitHubClient({ tokens: makeTokens(["t"]).provider, fetch })

    const error = await failure(() => client.rest("github.com", { path: "/x" }))
    expect(error.type).toBe("not_found")
    expect(error.message).toBe("GitHub could not find that. It may be private, or the number is wrong.")
  })

  it("maps another 4xx to refused with the host's message and first detail", async () => {
    const { fetch } = makeFetch([
      {
        status: 422,
        body: JSON.stringify({ message: "Validation Failed", errors: [{ message: "Reviews may not be empty" }] }),
      },
    ])
    const client = createGitHubClient({ tokens: makeTokens(["t"]).provider, fetch })

    const error = await failure(() => client.rest("github.com", { path: "/x" }))
    expect(error.type).toBe("refused")
    expect(error.message).toBe("Validation Failed: Reviews may not be empty")
  })

  it("maps a 5xx to failed", async () => {
    const { fetch } = makeFetch([{ status: 502, body: "bad gateway" }])
    const client = createGitHubClient({ tokens: makeTokens(["t"]).provider, fetch })

    const error = await failure(() => client.rest("github.com", { path: "/x" }))
    expect(error.type).toBe("failed")
    expect(error.data.status).toBe(502)
  })

  it("maps a thrown fetch to failed", async () => {
    const fetch: FetchLike = async () => {
      throw new Error("ECONNREFUSED")
    }
    const client = createGitHubClient({ tokens: makeTokens(["t"]).provider, fetch })

    const error = await failure(() => client.rest("github.com", { path: "/x" }))
    expect(error.type).toBe("failed")
    expect(error.message).toBe("Could not reach GitHub.")
  })

  it("refuses a body over maxBytes", async () => {
    const { fetch } = makeFetch([{ status: 200, body: JSON.stringify({ text: "x".repeat(500) }) }])
    const client = createGitHubClient({ tokens: makeTokens(["t"]).provider, fetch })

    const error = await failure(() => client.rest("github.com", { path: "/x", maxBytes: 100 }))
    expect(error.type).toBe("failed")
    expect(error.message).toBe("The response is too large.")
    expect(error.data.tooLarge).toBe(true)
  })
})

describe("createGitHubClient — ETag revalidation", () => {
  it("reuses the remembered body when the host answers 304", async () => {
    const { fetch, sent } = makeFetch([
      { status: 200, headers: { etag: 'W/"v1"', link: '<next>' }, body: '{"n":1}' },
      { status: 304, headers: { "x-ratelimit-remaining": "4999" } },
    ])
    const client = createGitHubClient({ tokens: makeTokens(["t"]).provider, fetch })

    const request = { path: "/repos/octo/widgets/pulls", query: { state: "open" }, etag: true }
    const first = await client.rest("github.com", request)
    const second = await client.rest("github.com", request)

    expect(first.data).toEqual({ n: 1 })
    expect(second.data).toEqual({ n: 1 })
    expect(second.status).toBe(200)
    expect(sent[0]!.headers["If-None-Match"]).toBeUndefined()
    expect(sent[1]!.headers["If-None-Match"]).toBe('W/"v1"')
    expect(second.headers.link).toBe("<next>")
    expect(second.headers["x-ratelimit-remaining"]).toBe("4999")
  })

  it("does not remember a body for a different accept header", async () => {
    const { fetch, sent } = makeFetch([
      { status: 200, headers: { etag: 'W/"v1"' }, body: '{"n":1}' },
      { status: 200, body: "text" },
    ])
    const client = createGitHubClient({ tokens: makeTokens(["t"]).provider, fetch })

    await client.rest("github.com", { path: "/x", etag: true })
    await client.restText("github.com", { path: "/x", accept: "text/plain", etag: true })
    expect(sent[1]!.headers["If-None-Match"]).toBeUndefined()
  })
})

describe("createGitHubClient — GraphQL", () => {
  it("posts the query and variables", async () => {
    const { fetch, sent } = makeFetch([{ status: 200, body: '{"data":{"viewer":{"login":"octo"}}}' }])
    const client = createGitHubClient({ tokens: makeTokens(["t"]).provider, fetch })

    const data = await client.graphql<{ viewer: { login: string } }>("github.com", "query($n: Int) { x(n: $n) }", {
      n: 1,
    })

    expect(data.viewer.login).toBe("octo")
    expect(sent[0]!.method).toBe("POST")
    expect(sent[0]!.url).toBe("https://api.github.com/graphql")
    expect(sent[0]!.headers["Content-Type"]).toBe("application/json")
    expect(JSON.parse(sent[0]!.body!)).toEqual({ query: "query($n: Int) { x(n: $n) }", variables: { n: 1 } })
  })

  it("maps errors without data by their type", async () => {
    const script = async (type: string, message: string) => {
      const { fetch } = makeFetch([{ status: 200, body: JSON.stringify({ data: null, errors: [{ type, message }] }) }])
      const client = createGitHubClient({ tokens: makeTokens(["t"]).provider, fetch })
      return failure(() => client.graphql("github.com", "query { x }"))
    }

    expect((await script("NOT_FOUND", "Could not resolve")).type).toBe("not_found")
    expect((await script("RATE_LIMITED", "API rate limit exceeded")).type).toBe("rate_limited")
    const forbidden = await script("FORBIDDEN", "Resource not accessible by integration")
    expect(forbidden.type).toBe("refused")
    expect(forbidden.message).toBe("Resource not accessible by integration")
    const scopes = await script("INSUFFICIENT_SCOPES", "Your token has not been granted the required scopes")
    expect(scopes.type).toBe("refused")
  })

  it("returns partial data when some fields failed", async () => {
    const { fetch } = makeFetch([
      {
        status: 200,
        body: JSON.stringify({
          data: { repository: { pullRequest: { number: 12 } } },
          errors: [{ type: "NOT_FOUND", message: "Could not resolve to a node" }],
        }),
      },
    ])
    const client = createGitHubClient({ tokens: makeTokens(["t"]).provider, fetch })

    const data = await client.graphql<{ repository: { pullRequest: { number: number } } }>("github.com", "query { x }")
    expect(data.repository.pullRequest.number).toBe(12)
  })

  it("throws for a refused mutation whose answer still has data when strict", async () => {
    // GitHub nulls the mutation field and leaves `data` non-null: the write did not happen.
    const answer = async (type: string, message: string) => {
      const { fetch } = makeFetch([
        {
          status: 200,
          body: JSON.stringify({ data: { mergePullRequest: null }, errors: [{ type, message }] }),
        },
      ])
      const client = createGitHubClient({ tokens: makeTokens(["t"]).provider, fetch })
      return failure(() => client.graphql("github.com", "mutation { x }", {}, { strict: true }))
    }

    const refused = await answer("UNPROCESSABLE", "Pull request is not mergeable")
    expect(refused.type).toBe("refused")
    expect(refused.message).toBe("Pull request is not mergeable")
    expect((await answer("FORBIDDEN", "Resource not accessible by integration")).type).toBe("refused")
    expect((await answer("NOT_FOUND", "Could not resolve to a node")).type).toBe("not_found")
    expect((await answer("RATE_LIMITED", "API rate limit exceeded")).type).toBe("rate_limited")
  })

  it("still returns data beside errors when strict is off", async () => {
    const { fetch } = makeFetch([
      {
        status: 200,
        body: JSON.stringify({
          data: { viewer: null, repository: { pullRequest: { number: 12 } } },
          errors: [{ type: "FORBIDDEN", message: "Resource not accessible by integration" }],
        }),
      },
    ])
    const client = createGitHubClient({ tokens: makeTokens(["t"]).provider, fetch })

    const data = await client.graphql<{ repository: { pullRequest: { number: number } } }>("github.com", "query { x }")
    expect(data.repository.pullRequest.number).toBe(12)
  })

  it("fails when the answer is neither data nor errors", async () => {
    const { fetch } = makeFetch([{ status: 200, body: "{}" }])
    const client = createGitHubClient({ tokens: makeTokens(["t"]).provider, fetch })

    expect((await failure(() => client.graphql("github.com", "query { x }"))).type).toBe("failed")
  })
})

describe("createGitHubClient — limits and viewer", () => {
  it("keeps at most eight requests in flight", async () => {
    let running = 0
    let peak = 0
    const gates: Array<() => void> = []
    const fetch: FetchLike = async () => {
      running += 1
      peak = Math.max(peak, running)
      await new Promise<void>((release) => gates.push(release))
      running -= 1
      return { status: 200, headers: { get: () => null }, text: async () => "{}" }
    }
    const client = createGitHubClient({ tokens: makeTokens(["t"]).provider, fetch })

    const calls = Array.from({ length: 12 }, (_, index) => client.rest("github.com", { path: `/x/${index}` }))
    await flush()
    expect(peak).toBe(8)
    expect(gates).toHaveLength(8)

    for (let step = 0; step < 40 && gates.length > 0; step++) {
      gates.shift()!()
      await flush()
    }
    await Promise.all(calls)
    expect(peak).toBe(8)
    expect(gates).toHaveLength(0)
  })

  it("remembers the viewer login for ten minutes", async () => {
    const clock = makeClock()
    const { fetch, sent } = makeFetch([
      { status: 200, body: '{"data":{"viewer":{"login":"octo"}}}' },
      { status: 200, body: '{"data":{"viewer":{"login":"octo"}}}' },
    ])
    const client = createGitHubClient({ tokens: makeTokens(["t"]).provider, fetch, clock })

    expect(await client.viewer("github.com")).toBe("octo")
    clock.advance(9 * 60_000)
    expect(await client.viewer("github.com")).toBe("octo")
    expect(sent).toHaveLength(1)
    clock.advance(61_000)
    expect(await client.viewer("github.com")).toBe("octo")
    expect(sent).toHaveLength(2)
  })

  it("answers null for the viewer when signed out", async () => {
    const { fetch, sent } = makeFetch()
    const client = createGitHubClient({ tokens: makeTokens([null]).provider, fetch })

    expect(await client.viewer("github.com")).toBeNull()
    expect(sent).toHaveLength(0)
  })
})
