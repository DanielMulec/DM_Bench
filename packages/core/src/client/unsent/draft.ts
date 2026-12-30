import { Schema } from "effect";

import { HostId, SessionId, StoredImage } from "../../shapes.ts";
import { sessionKey } from "../held.ts";

/** The name of the draft that holds a Session's unsent text. */
export const messageBoxDraft = "message-box";

/**
 * Names a draft: one of a Session's, filed under its Host (ADR 0018). A Session's drafts differ in
 * their `draft`, and each is kept and removed without the others.
 */
export const DraftRef = Schema.Struct({
  hostId: HostId,
  sessionId: SessionId,
  draft: Schema.String,
});
export type DraftRef = typeof DraftRef.Type;

/** What was written and attached and not sent; an image by its stored file, never by its bytes. */
export const UnsentDraft = Schema.Struct({
  text: Schema.String,
  images: Schema.Array(Schema.Struct({ image: StoredImage, name: Schema.String })),
});
export type UnsentDraft = typeof UnsentDraft.Type;

export const nothingUnsent: UnsentDraft = { text: "", images: [] };

/** A draft as it was changed last: when, and to what, or to null when nothing was left of it. */
export interface DraftChange {
  readonly ref: DraftRef;
  readonly draft: UnsentDraft | null;
  readonly at: number;
}

export const draftKey = (ref: DraftRef): string => `${sessionKey(ref)}/${ref.draft}`;

export const orNull = (draft: UnsentDraft): UnsentDraft | null =>
  draft.text === "" && draft.images.length === 0 ? null : draft;

const idsOf = ({ images }: UnsentDraft): string => images.map(({ image }) => image.id).join();

export const sameDraft = (a: UnsentDraft, b: UnsentDraft): boolean =>
  a.text === b.text && idsOf(a) === idsOf(b);

const textWith = (text: string, returned: string): string => {
  const before = text.trimEnd();
  if (before === "") {
    return returned;
  }
  return returned.trim() === "" || before.endsWith(returned.trimEnd())
    ? text
    : `${before}\n\n${returned}`;
};

/** The draft with what was handed back after it, once, however often it is added. */
export const withHandedBack = (draft: UnsentDraft, returned: UnsentDraft): UnsentDraft => {
  const held = new Set(draft.images.map(({ image }) => image.id));
  return {
    text: textWith(draft.text, returned.text),
    images: [...draft.images, ...returned.images.filter(({ image }) => !held.has(image.id))],
  };
};
