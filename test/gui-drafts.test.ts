import { describe, expect, test } from "bun:test"
import { DRAFTS_STORAGE_KEY, createDrafts, type Drafts } from "../src/gui/drafts"
import { keyString } from "../src/key"
import type { PrKey } from "../src/types"

const key: PrKey = { host: "github.com", repository: "octo/widgets", number: 12 }
const other: PrKey = { host: "github.com", repository: "octo/gadgets", number: 3 }

class FakeStorage {
  readonly values = new Map<string, string>()
  getItem(name: string): string | null {
    return this.values.get(name) ?? null
  }
  setItem(name: string, value: string): void {
    this.values.set(name, value)
  }
}

const make = (storage: FakeStorage): Drafts => createDrafts({ storage, reactive: false })

const stored = (storage: FakeStorage): Record<string, unknown> => {
  const raw = storage.getItem(DRAFTS_STORAGE_KEY)
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
}

const hasEntry = (storage: FakeStorage, value: PrKey): boolean =>
  Object.prototype.hasOwnProperty.call(stored(storage), keyString(value))

const comment = (path: string, line: number, body: string) => ({
  path,
  line,
  side: "RIGHT" as const,
  body,
})

describe("createDrafts — empty state", () => {
  test("returns an empty draft with the default verdict", () => {
    const drafts = make(new FakeStorage())
    expect(drafts.get(key)).toEqual({
      comments: [],
      body: "",
      verdict: "comment",
      commentBody: "",
      headSha: null,
    })
    expect(drafts.pending(key)).toBe(0)
  })
})

describe("createDrafts — line comments", () => {
  test("adds a comment with an id and remembers the head it was written against", () => {
    const drafts = make(new FakeStorage())
    const added = drafts.addComment(key, comment("src/a.ts", 4, "This needs a null check"), "sha-one")

    expect(added.id).toBeTruthy()
    expect(added.path).toBe("src/a.ts")
    expect(added.body).toBe("This needs a null check")
    const draft = drafts.get(key)
    expect(draft.comments).toHaveLength(1)
    expect(draft.comments[0]!.id).toBe(added.id)
    expect(draft.headSha).toBe("sha-one")
    expect(drafts.pending(key)).toBe(1)
  })

  test("keeps comments of different pull requests apart", () => {
    const drafts = make(new FakeStorage())
    drafts.addComment(key, comment("a.ts", 1, "one"), "sha")
    drafts.addComment(other, comment("b.ts", 2, "two"), "sha")
    drafts.addComment(other, comment("b.ts", 9, "three"), "sha")

    expect(drafts.pending(key)).toBe(1)
    expect(drafts.pending(other)).toBe(2)
  })

  test("updates and removes a comment by id", () => {
    const drafts = make(new FakeStorage())
    const first = drafts.addComment(key, comment("a.ts", 1, "first"), "sha")
    const second = drafts.addComment(key, comment("b.ts", 2, "second"), "sha")

    drafts.updateComment(key, first.id, "first, edited")
    expect(drafts.get(key).comments[0]!.body).toBe("first, edited")

    drafts.removeComment(key, second.id)
    expect(drafts.get(key).comments.map((entry) => entry.id)).toEqual([first.id])
    expect(drafts.pending(key)).toBe(1)

    // An unknown id changes nothing.
    drafts.updateComment(key, "nope", "x")
    drafts.removeComment(key, "nope")
    expect(drafts.get(key).comments).toHaveLength(1)
  })
})

describe("createDrafts — persistence", () => {
  test("persists under the documented key and reloads in a new instance", () => {
    const storage = new FakeStorage()
    const first = make(storage)
    const added = first.addComment(key, comment("src/a.ts", 4, "look here"), "sha-one")
    first.setBody(key, "Summary")
    first.setVerdict(key, "request_changes")
    first.setCommentBody(key, "A plain comment")

    expect(storage.getItem(DRAFTS_STORAGE_KEY)).toBeTruthy()

    const second = make(storage)
    const draft = second.get(key)
    expect(draft.comments).toEqual([{ ...added }])
    expect(draft.body).toBe("Summary")
    expect(draft.verdict).toBe("request_changes")
    expect(draft.commentBody).toBe("A plain comment")
    expect(draft.headSha).toBe("sha-one")
    expect(second.pending(key)).toBe(1)
  })

  test("writes synchronously when not reactive", () => {
    const storage = new FakeStorage()
    make(storage).addComment(key, comment("a.ts", 1, "one"), "sha")
    // No timer runs in this test, so a debounced write would leave the storage empty.
    expect(hasEntry(storage, key)).toBe(true)
  })

  test("removes an entry from storage when nothing is left in it", () => {
    const storage = new FakeStorage()
    const drafts = make(storage)
    const added = drafts.addComment(key, comment("a.ts", 1, "one"), "sha")
    expect(hasEntry(storage, key)).toBe(true)

    drafts.removeComment(key, added.id)
    expect(hasEntry(storage, key)).toBe(false)

    drafts.setBody(key, "")
    drafts.setCommentBody(key, "")
    drafts.setVerdict(key, "comment")
    expect(hasEntry(storage, key)).toBe(false)
  })

  test("keeps a draft whose only content is a chosen verdict", () => {
    const storage = new FakeStorage()
    const drafts = make(storage)
    drafts.setVerdict(key, "approve")
    expect(drafts.get(key).verdict).toBe("approve")
    expect(hasEntry(storage, key)).toBe(true)
  })
})

describe("createDrafts — clearReview", () => {
  test("drops the review and keeps the plain comment box", () => {
    const storage = new FakeStorage()
    const drafts = make(storage)
    drafts.addComment(key, comment("a.ts", 1, "one"), "sha")
    drafts.setBody(key, "Summary")
    drafts.setVerdict(key, "approve")
    drafts.setCommentBody(key, "Keep me")

    drafts.clearReview(key)
    const draft = drafts.get(key)
    expect(draft.comments).toEqual([])
    expect(draft.body).toBe("")
    expect(draft.verdict).toBe("comment")
    expect(draft.headSha).toBeNull()
    expect(draft.commentBody).toBe("Keep me")

    const reloaded = make(storage).get(key)
    expect(reloaded.commentBody).toBe("Keep me")
    expect(reloaded.comments).toEqual([])
  })

  test("removes the entry when the plain comment box is empty too", () => {
    const storage = new FakeStorage()
    const drafts = make(storage)
    drafts.addComment(key, comment("a.ts", 1, "one"), "sha")
    drafts.clearReview(key)
    expect(hasEntry(storage, key)).toBe(false)
  })
})

describe("createDrafts — two instances over one storage", () => {
  test("keeps the other instance's drafts instead of overwriting them", () => {
    const storage = new FakeStorage()
    // The natural wiring: every panel render gets its own instance, and each starts from the same stored record.
    const first = make(storage)
    const second = make(storage)

    first.setCommentBody(key, "from A")
    second.setCommentBody(other, "from B")

    const third = make(storage)
    expect(third.get(key).commentBody).toBe("from A")
    expect(third.get(other).commentBody).toBe("from B")
  })

  test("does not resurrect an entry another instance removed", () => {
    const storage = new FakeStorage()
    const first = make(storage)
    const second = make(storage)
    const added = first.addComment(key, comment("a.ts", 1, "one"), "sha")
    // The second instance still holds the snapshot it took before that write.
    expect(second.pending(key)).toBe(0)

    first.removeComment(key, added.id)
    second.setCommentBody(other, "from B")

    expect(hasEntry(storage, key)).toBe(false)
    expect(hasEntry(storage, other)).toBe(true)
  })

  test("dispose is safe to call twice, with nothing to flush", () => {
    const storage = new FakeStorage()
    const drafts = make(storage)
    drafts.setBody(key, "Summary")
    drafts.dispose()
    drafts.dispose()
    expect(make(storage).get(key).body).toBe("Summary")
  })
})

describe("createDrafts — other windows", () => {
  /** The window and document listeners an instance registers, so a test can fire the events. */
  class FakeListeners {
    readonly all = new Map<string, Set<(event: unknown) => void>>()
    add = (type: string, listener: (event: unknown) => void) => {
      const set = this.all.get(type) ?? new Set()
      set.add(listener)
      this.all.set(type, set)
    }
    remove = (type: string, listener: (event: unknown) => void) => {
      this.all.get(type)?.delete(listener)
    }
    count(type: string): number {
      return this.all.get(type)?.size ?? 0
    }
    emit(type: string): void {
      for (const listener of [...(this.all.get(type) ?? [])]) listener({ key: DRAFTS_STORAGE_KEY })
    }
  }

  /** Runs `run` with fake window/document globals, then restores whatever was there. */
  function withBrowser<T>(listeners: FakeListeners, storage: FakeStorage, run: () => T): T {
    const target = globalThis as unknown as Record<string, unknown>
    const values: Record<string, unknown> = {
      window: {
        localStorage: storage,
        addEventListener: listeners.add,
        removeEventListener: listeners.remove,
      },
      document: {
        visibilityState: "visible",
        addEventListener: listeners.add,
        removeEventListener: listeners.remove,
      },
    }
    const saved = new Map<string, unknown>()
    for (const [name, value] of Object.entries(values)) {
      saved.set(name, target[name])
      target[name] = value
    }
    try {
      return run()
    } finally {
      for (const [name, value] of saved) {
        if (value === undefined) Reflect.deleteProperty(target, name)
        else target[name] = value
      }
    }
  }

  test("a storage event shows another window's write, and dispose removes every listener", () => {
    const storage = new FakeStorage()
    const listeners = new FakeListeners()
    withBrowser(listeners, storage, () => {
      const drafts = createDrafts({ storage })
      expect(drafts.get(key).commentBody).toBe("")

      storage.setItem(
        DRAFTS_STORAGE_KEY,
        JSON.stringify({
          [keyString(key)]: {
            comments: [],
            body: "",
            verdict: "comment",
            commentBody: "from another window",
            headSha: null,
          },
        }),
      )
      listeners.emit("storage")
      expect(drafts.get(key).commentBody).toBe("from another window")

      drafts.dispose()
      expect(listeners.count("storage")).toBe(0)
      expect(listeners.count("pagehide")).toBe(0)
      expect(listeners.count("visibilitychange")).toBe(0)
    })
  })
})

describe("createDrafts — corrupt storage", () => {
  test("ignores a value that is not JSON", () => {
    const storage = new FakeStorage()
    storage.setItem(DRAFTS_STORAGE_KEY, "{not json")
    const drafts = make(storage)
    expect(drafts.get(key).comments).toEqual([])
    expect(drafts.pending(key)).toBe(0)
  })

  test("ignores a stored JSON value that is not an object", () => {
    const storage = new FakeStorage()
    storage.setItem(DRAFTS_STORAGE_KEY, "[1,2,3]")
    expect(make(storage).pending(key)).toBe(0)
  })

  test("drops entries with the wrong shape and keeps valid comments of a partly corrupt entry", () => {
    const storage = new FakeStorage()
    storage.setItem(
      DRAFTS_STORAGE_KEY,
      JSON.stringify({
        [keyString(key)]: {
          comments: [
            { id: "c1", path: "a.ts", line: 3, side: "RIGHT", body: "valid" },
            { id: "c2", path: "a.ts", line: "4", side: "RIGHT", body: "bad line" },
            { id: "c3", path: "a.ts", line: 5, side: "SIDEWAYS", body: "bad side" },
            { id: "c4", path: "a.ts", line: 6, side: "LEFT", body: "left side" },
          ],
          body: 42,
          verdict: "bogus",
          headSha: 7,
        },
        [keyString(other)]: "not a draft",
        "not a key": { comments: [], body: "dropped because it is empty" },
      }),
    )

    const drafts = make(storage)
    const draft = drafts.get(key)
    expect(draft.comments.map((entry) => entry.id)).toEqual(["c1", "c4"])
    expect(draft.body).toBe("")
    expect(draft.verdict).toBe("comment")
    expect(draft.headSha).toBeNull()
    expect(drafts.pending(other)).toBe(0)
  })
})
