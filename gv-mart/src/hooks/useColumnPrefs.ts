import { useCallback, useEffect, useState } from "react"
import { useProfile } from "@/hooks/useProfile"

/** `order` is optional so envelopes saved before column re-ordering still read. */
type PrefsEnvelope = { data: string[]; order?: string[]; updatedAt: number }
type Prefs<K> = { visible: Set<K>; order: K[] }

/** Catalog keys in the saved order; keys the save doesn't know (new columns) follow in catalog order. */
export function orderKeys<K extends string>(allKeys: readonly K[], saved: readonly string[] | undefined): K[] {
  const known = (saved ?? []).filter((k): k is K => (allKeys as readonly string[]).includes(k))
  return [...new Set([...known, ...allKeys])]
}

function read<K extends string>(storageKey: string, allKeys: readonly K[], defaults: readonly K[]): Prefs<K> {
  try {
    const raw = localStorage.getItem(storageKey)
    if (raw) {
      const parsed = JSON.parse(raw) as PrefsEnvelope
      // Drop keys the catalog no longer has, so a renamed/removed column in a
      // later release can't leave a ghost entry behind.
      if (Array.isArray(parsed.data)) {
        return { visible: new Set(allKeys.filter((k) => parsed.data.includes(k))), order: orderKeys(allKeys, Array.isArray(parsed.order) ? parsed.order : undefined) }
      }
    }
  } catch {
    // Corrupt/unavailable storage — fall back to defaults.
  }
  return { visible: new Set(defaults), order: [...allKeys] }
}

/**
 * Per-admin, per-report column visibility and order, persisted in localStorage using
 * the same `{ data, updatedAt }` envelope + try/catch degradation as
 * useLocalDraft. `allKeys` is the fixed catalog of columns the report can
 * show (its order is the default display order); `defaults` is what shows until the
 * admin changes anything. `ordered` + `move` let a report re-arrange columns
 * (spec Phase 6); reports that don't use them keep the catalog order.
 */
export function useColumnPrefs<K extends string>(reportKey: string, allKeys: readonly K[], defaults: readonly K[]) {
  const { data: profile } = useProfile()
  const storageKey = `gv.reportColumns.${profile?.id ?? "anon"}.${reportKey}`
  const [state, setState] = useState(() => ({ key: storageKey, ...read(storageKey, allKeys, defaults) }))

  // The profile id arrives async, so re-read when the storage key changes.
  useEffect(() => {
    setState((s) => (s.key === storageKey ? s : { key: storageKey, ...read(storageKey, allKeys, defaults) }))
    // allKeys/defaults are module-level constants at every call site.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageKey])

  const persist = useCallback(
    (next: Prefs<K>) => {
      setState({ key: storageKey, ...next })
      try {
        const envelope: PrefsEnvelope = { data: [...next.visible], order: next.order, updatedAt: Date.now() }
        localStorage.setItem(storageKey, JSON.stringify(envelope))
      } catch {
        // Storage full/unavailable — the choice just won't survive a reload.
      }
    },
    [storageKey]
  )

  const toggle = useCallback(
    (key: K) => {
      const next = new Set(state.visible)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      persist({ visible: next, order: state.order })
    },
    [state.visible, state.order, persist]
  )

  /** Move a column one place left (-1) or right (+1); no-op at either end. */
  const move = useCallback(
    (key: K, delta: -1 | 1) => {
      const order = [...state.order]
      const i = order.indexOf(key)
      const j = i + delta
      if (i < 0 || j < 0 || j >= order.length) return
      ;[order[i], order[j]] = [order[j], order[i]]
      persist({ visible: state.visible, order })
    },
    [state.visible, state.order, persist]
  )

  const reset = useCallback(() => {
    try {
      localStorage.removeItem(storageKey)
    } catch {
      // ignore
    }
    setState({ key: storageKey, visible: new Set(defaults), order: [...allKeys] })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageKey])

  const isVisible = useCallback((key: K) => state.visible.has(key), [state.visible])

  return { visible: state.visible, ordered: state.order, isVisible, toggle, move, reset }
}
