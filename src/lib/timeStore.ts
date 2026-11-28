import { useSyncExternalStore } from 'react'

export interface TimeStore {
  get(): number
  set(value: number): void
  subscribe(listener: () => void): () => void
}

/** Holds the playhead position outside React state so only time-aware widgets re-render each frame. */
export function createTimeStore(initial = 0): TimeStore {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    get: () => value,
    set(next) {
      if (Math.abs(next - value) < 1e-4) return
      value = next
      listeners.forEach((listener) => listener())
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

export function useTime(store: TimeStore) {
  return useSyncExternalStore(store.subscribe, store.get, store.get)
}
