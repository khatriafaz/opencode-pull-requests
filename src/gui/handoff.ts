import type { Context, MountedSession, SessionScreen } from "@opencode/plugin/gui"
import { describeError } from "./api"
import { failureTitle, text as pluginText, type PrStore } from "./state"
import { prUrl } from "../key"
import type { HandoffInput, PrKey } from "../types"

/** Puts text into the session's composer and focuses it. */
export function addToChat(screen: SessionScreen, text: string): void {
  screen.composer.insert(text)
  screen.composer.focus()
}

/**
 * Builds the hand-off prompt on the server, then either puts it in this session's composer ("here") or starts a new
 * session in `directory` with it ("new"), whose tab opens in the background with a toast.
 */
export async function startHandoff(
  ctx: Context,
  store: PrStore,
  input: {
    session: MountedSession
    screen: SessionScreen
    handoff: HandoffInput
    target: "here" | "new"
    directory?: string
    send?: boolean
  },
): Promise<void> {
  const built = await store.load(input.session, "prHandoff", input.handoff, { staleMs: 0 })
  if (!built) {
    const failure = store.read(input.session, "prHandoff", input.handoff).error
    const title = pluginText(ctx, "common.toast.handoffFailed", "Could not prepare the hand-off")
    ctx.toast.show({
      variant: "error",
      title: failure ? failureTitle(ctx, failure.type, title) : title,
      description: failure?.message,
    })
    return
  }

  if (input.target === "new") {
    // A new session has no composer to fill, so the prompt is always sent with it.
    await startSession(ctx, store, {
      from: input.session,
      directory: input.directory ?? input.session.directory,
      title: built.title,
      prompt: built.prompt,
      link: input.handoff.key,
    })
    return
  }

  if (input.send) {
    try {
      // `queue` matches the composer's follow-up behaviour: the agent takes it at its next step.
      await input.session.server.client.session.prompt({
        sessionID: input.session.id,
        text: built.prompt,
        delivery: "queue",
      })
      ctx.toast.show({ variant: "success", title: pluginText(ctx, "common.toast.sentToAgent", "Sent to the agent") })
    } catch (error) {
      ctx.toast.show({
        variant: "error",
        title: pluginText(ctx, "common.toast.sendFailed", "Could not send the prompt"),
        description: describeError(error).message,
        duration: 10_000,
      })
    }
    return
  }

  addToChat(input.screen, built.prompt)
  ctx.toast.show({
    variant: "success",
    title: pluginText(ctx, "common.toast.addedToComposer", "Added to the composer"),
  })
}

/**
 * Creates a session in `directory` on the session's server, optionally sends `prompt`, links the pull request to it
 * and opens its tab in the background. Used by checkout and "new" hand-offs. Returns the new session id, or undefined
 * when the server could not create it (a toast says why).
 */
export async function startSession(
  ctx: Context,
  store: PrStore,
  input: { from: MountedSession; directory: string; title: string; prompt?: string; link?: PrKey },
): Promise<string | undefined> {
  const server = input.from.server
  const open = (id: string) => ctx.tabs.open({ server: server.id, id }, { focus: false })
  // SAFETY: the composer model's fields are the session's `model` input fields; a variant is optional.
  const model = ctx.screen.current()?.composer.model()

  let id: string
  try {
    const created = await server.client.session.create({
      title: input.title,
      location: { directory: input.directory },
      ...(model
        ? {
            model: {
              id: model.modelID,
              providerID: model.providerID,
              ...(model.variant ? { variant: model.variant } : {}),
            },
          }
        : {}),
    })
    id = created.id
  } catch (error) {
    ctx.toast.show({
      variant: "error",
      title: pluginText(ctx, "common.toast.sessionFailed", "Could not start the session"),
      description: describeError(error).message,
      duration: 10_000,
    })
    return undefined
  }

  const openLabel = pluginText(ctx, "common.open", "Open")
  if (input.prompt !== undefined) {
    try {
      await server.client.session.prompt({ sessionID: id, text: input.prompt })
    } catch (error) {
      // The session exists and may be usable by hand, so open it and say the prompt is missing.
      ctx.toast.show({
        variant: "error",
        title: pluginText(ctx, "common.toast.promptFailed", "The session started, but the prompt could not be sent"),
        description: describeError(error).message,
        duration: 15_000,
        actions: [{ label: openLabel, run: () => ctx.tabs.open({ server: server.id, id }, { focus: true }) }],
      })
      open(id)
      return id
    }
  }

  if (input.link) {
    await store.mutate(input.from, "linksLink", { sessionID: id, key: input.link, url: prUrl(input.link) })
  }

  open(id)
  ctx.toast.show({
    variant: "success",
    title:
      input.prompt === undefined
        ? pluginText(ctx, "common.toast.sessionOpened", "Session opened")
        : pluginText(ctx, "common.toast.sessionStarted", "Session started"),
    description: input.title,
    duration: 8000,
    actions: [{ label: openLabel, run: () => ctx.tabs.open({ server: server.id, id }, { focus: true }) }],
  })
  return id
}
