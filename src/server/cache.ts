/**
 * A read cache: entries live for their own TTL, and the oldest entry is dropped when the cache is full.
 *
 * Every read of a pull request is expensive (one or more host round trips), so the readers keep what they got for a
 * short while. Nothing here knows about pull requests: `reads.ts` picks the keys and the TTLs.
 */
import type { Clock } from "./ports"

export interface TtlCache<T> {
  /** The value, or undefined when absent or expired. */
  get(key: string): T | undefined
  /** Stores a value for `ttlMs`; re-inserts the key so the newest entry is the last one dropped. */
  set(key: string, value: T, ttlMs: number): void
  delete(key: string): void
  /** Drops every entry the predicate accepts. */
  deleteWhere(predicate: (key: string, value: T) => boolean): void
  /** Entries currently held, expired ones included until they are read or dropped. */
  readonly size: number
}

export interface TtlCacheOptions {
  clock: Clock
  /** Entries kept before the oldest is dropped. */
  maxEntries: number
}

interface Entry<T> {
  value: T
  expiresAt: number
}

/** A TTL cache with a fixed capacity. `clock` is injected so tests need no real time. */
export function createTtlCache<T>(options: TtlCacheOptions): TtlCache<T> {
  const { clock, maxEntries } = options
  const entries = new Map<string, Entry<T>>()

  const live = (key: string): Entry<T> | undefined => {
    const entry = entries.get(key)
    if (entry === undefined) return undefined
    if (entry.expiresAt <= clock.now()) {
      entries.delete(key)
      return undefined
    }
    return entry
  }

  return {
    get(key) {
      return live(key)?.value
    },
    set(key, value, ttlMs) {
      // Delete first: a re-set key moves to the end of the insertion order, so recency is the eviction order.
      entries.delete(key)
      entries.set(key, { value, expiresAt: clock.now() + ttlMs })
      while (entries.size > Math.max(1, maxEntries)) {
        const oldest = entries.keys().next()
        if (oldest.done === true) break
        entries.delete(oldest.value)
      }
    },
    delete(key) {
      entries.delete(key)
    },
    deleteWhere(predicate) {
      for (const [key, entry] of entries) {
        if (predicate(key, entry.value)) entries.delete(key)
      }
    },
    get size() {
      return entries.size
    },
  }
}

export interface InFlight {
  /** Runs `load` now, or returns the promise of an identical key already loading. */
  run<T>(key: string, load: () => Promise<T>): Promise<T>
}

/** Shares one promise between concurrent callers asking for the same key. A failed load is not remembered. */
export function createInFlight(): InFlight {
  const pending = new Map<string, Promise<unknown>>()
  return {
    run<T>(key: string, load: () => Promise<T>): Promise<T> {
      const known = pending.get(key)
      if (known !== undefined) return known as Promise<T>
      const value = load()
      pending.set(key, value)
      const forget = () => {
        if (pending.get(key) === value) pending.delete(key)
      }
      value.then(forget, forget)
      return value
    },
  }
}
