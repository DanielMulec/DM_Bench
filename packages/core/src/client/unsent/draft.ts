import { Schema } from "effect";

import { HostId, SessionId, StoredImage } from "../../shapes.ts";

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

const Text = Schema.String;
const Images = Schema.Array(Schema.Struct({ image: StoredImage, name: Schema.String }));

/** What was written and attached and not sent; an image by its stored file, never by its bytes. */
export const UnsentDraft = Schema.Struct({ text: Text, images: Images });
export type UnsentDraft = typeof UnsentDraft.Type;

/** The fields of a draft that a change names; it leaves the others as they are. */
export const DraftFields = Schema.Struct({
  text: Schema.optionalKey(Text),
  images: Schema.optionalKey(Images),
});
export type DraftFields = typeof DraftFields.Type;

export const nothingUnsent: UnsentDraft = { text: "", images: [] };

/** A change of a draft whose other fields may not be known yet. */
export interface DraftEdit {
  readonly ref: DraftRef;
  /** Null when nothing was left of the draft. */
  readonly draft: DraftFields | null;
  /** Later for a later change, also after the clock was set back. */
  readonly at: number;
}

/** A draft as it was changed last. */
export interface DraftChange extends DraftEdit {
  readonly draft: UnsentDraft | null;
}

export const draftKey = ({ draft, hostId, sessionId }: DraftRef): string =>
  JSON.stringify([hostId, sessionId, draft]);

const nullIfEmpty = (draft: UnsentDraft): UnsentDraft | null =>
  draft.text === "" && draft.images.length === 0 ? null : draft;

export const isWholeDraft = (fields: DraftFields): fields is UnsentDraft =>
  fields.text !== undefined && fields.images !== undefined;

export const draftAfter = (
  before: DraftFields | null | undefined,
  fields: DraftFields | null,
): UnsentDraft | null =>
  fields === null ? null : nullIfEmpty({ ...nothingUnsent, ...before, ...fields });

/** Both changes as one, which names the fields that either names. */
export const fieldsAfter = (
  before: DraftFields | null | undefined,
  fields: DraftFields | null,
): DraftFields | null => {
  if (fields === null) {
    return null;
  }
  const both = { ...(before === null ? nothingUnsent : before), ...fields };
  return isWholeDraft(both) ? nullIfEmpty(both) : both;
};

const idsOf = ({ images }: UnsentDraft): string => images.map(({ image }) => image.id).join();

export const sameDraft = (a: UnsentDraft, b: UnsentDraft): boolean =>
  a.text === b.text && idsOf(a) === idsOf(b);

const textWith = (text: string, returned: string): string => {
  const before = text.trimEnd();
  const added = returned.trimEnd();
  if (before === "") {
    return returned;
  }
  return added === "" || before === added || before.endsWith(`\n\n${added}`)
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
