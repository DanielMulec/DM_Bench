import { useSyncExternalStore } from "react"

import { getSettings } from "../prototype/settings.ts"
import { screenshot } from "./made-up.ts"
import type { UserMessage } from "./types.ts"

export type Draft = { text: string; images: NonNullable<UserMessage["images"]> }
const EMPTY: Draft = { text: "", images: [] }

// One draft per Session, kept outside React so that switching the variant keeps what was typed.
const drafts = new Map<string, Draft>()
const listeners = new Set<() => void>()
let attached = 0

const getDraft = () => drafts.get(getSettings().session) ?? EMPTY
export function setDraft(patch: Partial<Draft>) {
  drafts.set(getSettings().session, { ...getDraft(), ...patch })
  listeners.forEach((listener) => listener())
}
export const clearDraft = () => setDraft(EMPTY)

export function useDraft() {
  return useSyncExternalStore((listener) => {
    listeners.add(listener)
    return () => void listeners.delete(listener)
  }, getDraft)
}

/** Made up: there is no file picker, every attachment is the same drawn screenshot. */
export function attachImage() {
  setDraft({ images: [...getDraft().images, { src: screenshot, alt: `Made-up screenshot ${++attached}` }] })
}
export function removeImage(alt: string) {
  setDraft({ images: getDraft().images.filter((image) => image.alt !== alt) })
}

export const focusMessageBox = () => document.querySelector<HTMLTextAreaElement>("textarea[data-message-box]")?.focus()

/** Puts a suggested message into the message box, after anything already typed there. */
export function takeSuggestion(suggestion: string) {
  const { text } = getDraft()
  if (!text.includes(suggestion)) setDraft({ text: text.trim() ? `${text.trimEnd()}\n\n${suggestion}` : suggestion })
  focusMessageBox()
}
