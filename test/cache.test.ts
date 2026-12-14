import { describe, expect, test } from "bun:test"
import { createInFlight, createTtlCache } from "../src/server/cache"

/** A clock that only moves when the test says so. */
function fakeClock() {
  let time = 1_000
  return {
    clock: { now: () => time },
    advance(ms: number) {
      time += ms
    },
  }
}

describe("createTtlCache", () => {
  test("returns a value until its ttl runs out", () => {
    const { clock, advance } = fakeClock()
    const cache = createTtlCache<string>({ clock, maxEntries: 10 })
    cache.set("a", "one", 1_000)
    expect(cache.get("a")).toBe("one")
    advance(999)
    expect(cache.get("a")).toBe("one")
    advance(1)
    expect(cache.get("a")).toBeUndefined()
  })

  test("keeps a re-set key under its own ttl", () => {
    const { clock, advance } = fakeClock()
    const cache = createTtlCache<string>({ clock, maxEntries: 10 })
    cache.set("a", "one", 1_000)
    advance(500)
    cache.set("a", "two", 5_000)
    advance(1_000)
    expect(cache.get("a")).toBe("two")
  })

  test("drops the oldest entry at the cap", () => {
    const { clock } = fakeClock()
    const cache = createTtlCache<number>({ clock, maxEntries: 2 })
    cache.set("a", 1, 60_000)
    cache.set("b", 2, 60_000)
    cache.set("c", 3, 60_000)
    expect(cache.get("a")).toBeUndefined()
    expect(cache.get("b")).toBe(2)
    expect(cache.get("c")).toBe(3)
    expect(cache.size).toBe(2)
  })

  test("a re-set key counts as the newest entry, so it survives the cap", () => {
    const { clock } = fakeClock()
    const cache = createTtlCache<number>({ clock, maxEntries: 2 })
    cache.set("a", 1, 60_000)
    cache.set("b", 2, 60_000)
    cache.set("a", 10, 60_000)
    cache.set("c", 3, 60_000)
    expect(cache.get("a")).toBe(10)
    expect(cache.get("b")).toBeUndefined()
    expect(cache.get("c")).toBe(3)
  })

  test("delete and deleteWhere drop entries", () => {
    const { clock } = fakeClock()
    const cache = createTtlCache<string>({ clock, maxEntries: 10 })
    cache.set("a|one|", "a", 60_000)
    cache.set("a|two|", "b", 60_000)
    cache.set("b|three|", "c", 60_000)
    cache.delete("a|one|")
    expect(cache.get("a|one|")).toBeUndefined()
    cache.deleteWhere((key, value) => key.startsWith("a|") || value === "c")
    expect(cache.get("a|two|")).toBeUndefined()
    expect(cache.get("b|three|")).toBeUndefined()
    expect(cache.size).toBe(0)
  })

  test("an expired entry is dropped as it is read", () => {
    const { clock, advance } = fakeClock()
    const cache = createTtlCache<string>({ clock, maxEntries: 10 })
    cache.set("a", "one", 10)
    advance(10)
    expect(cache.get("a")).toBeUndefined()
    expect(cache.size).toBe(0)
  })
})

describe("createInFlight", () => {
  test("shares one promise between identical concurrent reads", async () => {
    const inFlight = createInFlight()
    let loads = 0
    const load = async () => {
      loads += 1
      return "value"
    }
    const [first, second] = await Promise.all([inFlight.run("a", load), inFlight.run("a", load)])
    expect(first).toBe("value")
    expect(second).toBe("value")
    expect(loads).toBe(1)
  })

  test("forgets a failed load, so the next call retries", async () => {
    const inFlight = createInFlight()
    let loads = 0
    const failing = () => {
      loads += 1
      return Promise.reject(new Error("nope"))
    }
    await expect(inFlight.run("a", failing)).rejects.toThrow("nope")
    await expect(inFlight.run("a", failing)).rejects.toThrow("nope")
    expect(loads).toBe(2)
  })

  test("different keys load independently", async () => {
    const inFlight = createInFlight()
    const [first, second] = await Promise.all([
      inFlight.run("a", async () => 1),
      inFlight.run("b", async () => 2),
    ])
    expect(first).toBe(1)
    expect(second).toBe(2)
  })
})
