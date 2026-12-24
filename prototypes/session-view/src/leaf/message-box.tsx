import { XIcon } from "lucide-react"
import type { ComponentProps, KeyboardEvent } from "react"

import { cn } from "@/lib/utils"
import { clearDraft, removeImage, setDraft, useDraft } from "@/session/draft"
import { sendMessage } from "@/session/replay"
import type { UserMessage } from "@/session/types"

import { followEnd } from "./session-list"

/** What the message boxes of all variants share. Each variant lays them out itself. */
export function useMessageBox() {
  const draft = useDraft()
  const empty = !draft.text.trim() && !draft.images.length
  const send = () => {
    if (empty) return
    sendMessage(draft.text.trim(), draft.images)
    clearDraft()
    followEnd()
  }
  return { images: draft.images, text: draft.text, empty, send }
}

/** Enter sends and Shift+Enter starts a new line; on a touch screen Enter starts a new line, as phone keyboards do. */
export function MessageField({ text, onSend, ...props }: { text: string; onSend: () => void } & Omit<ComponentProps<"textarea">, "value" | "onChange" | "onKeyDown">) {
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || matchMedia("(pointer: coarse)").matches) return
    event.preventDefault()
    onSend()
  }
  return <textarea aria-label="Message" data-message-box rows={1} value={text} onChange={(event) => setDraft({ text: event.target.value })} onKeyDown={onKeyDown} {...props} />
}

/** The attachments of the message being written. */
export function AttachedImages({ images, className }: { images: NonNullable<UserMessage["images"]>; className?: string }) {
  if (!images.length) return null
  return (
    <ul aria-label="Attached" className={cn("flex flex-wrap gap-2.5", className)}>
      {images.map((image) => (
        <li key={image.alt} className="relative">
          <img src={image.src} alt={image.alt} title={image.alt} className="size-16 rounded-lg border object-cover object-top" />
          <button
            type="button"
            aria-label={`Remove ${image.alt}`}
            onClick={() => removeImage(image.alt)}
            className="absolute -top-2 -right-2 flex size-6 items-center justify-center rounded-full border bg-popover text-popover-foreground shadow-sm after:absolute after:-inset-2 hover:bg-muted"
          >
            <XIcon className="size-3.5" />
          </button>
        </li>
      ))}
    </ul>
  )
}

export const NOT_SENT = "not sent: prototype"
