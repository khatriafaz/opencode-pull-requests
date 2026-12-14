import type { MountedSession } from "@opencode/plugin/gui"
import type { Events, FailureType, MethodInput, MethodName, MethodOutput } from "../rpc"
import { PullRequests } from "../rpc"

/** Every failure type the server part may return (see rpc.ts). */
const FAILURE_TYPES: readonly FailureType[] = [
  "not_found",
  "not_authenticated",
  "no_repository",
  "rate_limited",
  "invalid_input",
  "stale_head",
  "refused",
  "failed",
]

const isFailureType = (value: unknown): value is FailureType =>
  typeof value === "string" && FAILURE_TYPES.some((type) => type === value)

/**
 * A failed call. `type` is a `FailureType` from rpc.ts, or "rpc" for transport/system errors (server part missing,
 * invalid input, invalid output, internal error…). `data` is whatever extra fields the server sent.
 */
export class ApiError extends Error {
  readonly type: FailureType | "rpc"
  readonly data: Record<string, unknown>

  constructor(type: FailureType | "rpc", message: string, data: Record<string, unknown> = {}) {
    super(message)
    this.name = "ApiError"
    this.type = type
    this.data = data
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/**
 * The RPC client throws `{ type, message, data? }` for a handler error and `rpc.*` types for system errors (see
 * `@opencode/client`'s `makeRpc`). Everything else, such as a plain `Error` from a broken connection, is a transport
 * failure.
 */
function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error
  if (isRecord(error) && typeof error.type === "string") {
    const message = typeof error.message === "string" ? error.message : error.type
    const data = isRecord(error.data) ? error.data : {}
    // `rpc.unavailable`, `rpc.invalid_input`, … are the client's own failures, not pull request failures.
    return new ApiError(isFailureType(error.type) ? error.type : "rpc", message, data)
  }
  if (error instanceof Error) return new ApiError("rpc", error.message)
  return new ApiError("rpc", typeof error === "string" ? error : String(error))
}

/** `{type, message}` for any thrown value, so views and toasts never have to narrow it themselves. */
export function describeError(error: unknown): { type: FailureType | "rpc"; message: string } {
  const failure = toApiError(error)
  return { type: failure.type, message: failure.message }
}

/** One RPC method of the server part. Its JSON Schema output is `unknown`; the Methods table is the real contract. */
type MethodCall = (
  input: unknown,
  options: { location: { directory: string } },
) => Promise<unknown>

/**
 * Calls one method of the server part on the session's server, for the session's directory. Rejects with `ApiError`;
 * a handler's typed failure keeps its `type`, anything else becomes type "rpc".
 */
export async function call<K extends MethodName>(
  session: MountedSession,
  name: K,
  input: MethodInput<K>,
): Promise<MethodOutput<K>> {
  try {
    // SAFETY: the RPC client types every method's input/output from the JSON Schemas, which say "an object"; the
    // Methods table in rpc.ts is the real contract, and it is what this signature exposes.
    const run = session.server.client.rpc(PullRequests)[name] as unknown as MethodCall
    const output = await run(input, { location: { directory: session.directory } })
    return output as MethodOutput<K>
  } catch (error) {
    throw toApiError(error)
  }
}

/** Subscribes to a server event of this plugin on the session's server. Returns an unsubscribe. */
export function onEvent<E extends keyof Events>(
  session: MountedSession,
  name: E,
  listener: (data: Events[E]) => void,
): () => void {
  const client = session.server.client.rpc(PullRequests)
  return client.events.on(name, (event) => {
    // SAFETY: the event schema is `{sessionID: string}` (links) or `{host, repository, number}` (pr), which is the
    // `Events[E]` contract.
    listener(event.data as Events[E])
  })
}
