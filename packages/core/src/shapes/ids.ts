import { Schema } from "effect";

/** The Host's own id, made once for its Data Folder. */
export const HostId = Schema.String.pipe(Schema.brand("HostId"));
export type HostId = typeof HostId.Type;

export const ProjectId = Schema.String.pipe(Schema.brand("ProjectId"));
export type ProjectId = typeof ProjectId.Type;

export const SessionId = Schema.String.pipe(Schema.brand("SessionId"));
export type SessionId = typeof SessionId.Type;

/** The id of a Session Item, unique within its Session. */
export const SessionItemId = Schema.String.pipe(Schema.brand("SessionItemId"));
export type SessionItemId = typeof SessionItemId.Type;

export const TurnId = Schema.String.pipe(Schema.brand("TurnId"));
export type TurnId = typeof TurnId.Type;
