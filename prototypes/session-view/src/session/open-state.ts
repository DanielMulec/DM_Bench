import { useSyncExternalStore } from "react"

// Which rows are open. Kept outside React because the long list unmounts rows that scroll away.
const open = new Map<string, boolean>()
let version = 0
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export function setOpen(id: string, value: boolean) {
  open.set(id, value)
  version++
  listeners.forEach((listener) => listener())
}
export const isOpen = (id: string, byDefault = false) => open.get(id) ?? byDefault

export function useOpen(id: string, byDefault = false) {
  const value = useSyncExternalStore(subscribe, () => isOpen(id, byDefault))
  return [value, (next: boolean) => setOpen(id, next)] as const
}
/** For lists whose rows depend on what is open. */
export function useOpenVersion() {
  return useSyncExternalStore(subscribe, () => version)
}
