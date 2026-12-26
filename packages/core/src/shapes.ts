/**
 * The message shapes of the connection between a Client and the Host: declared once and
 * checked on both sides.
 */
import { Schema } from "effect";
import { Rpc, RpcGroup, RpcMiddleware } from "effect/rpc";

/**
 * The version of the connection. A Client and a Host of different versions refuse each other.
 * Version 2 brought the Host's id and the date of each Session's newest change.
 */
export const connectionVersion = 2;

/** The path on the Host's port where the connection is opened. */
export const connectionPath = "/connection";

/** The subprotocol that carries the connection's version. */
export const versionProtocol = (version: number): string => `dm-bench.${version}`;

/** The prefix of the subprotocol that carries a Client's access when the connection opens. */
export const accessProtocolPrefix = "dm-bench-access.";

/** The header that carries a Client's access on every request. */
export const accessHeader = "dm-bench-access";

/** The close code with which the Host refuses a Client of another version. */
export const versionMismatchCloseCode = 4001;

/** The Host's own id, made once for its Data Folder. */
export const HostId = Schema.String.pipe(Schema.brand("HostId"));
export type HostId = typeof HostId.Type;

export const ProjectId = Schema.String.pipe(Schema.brand("ProjectId"));
export type ProjectId = typeof ProjectId.Type;

export const SessionId = Schema.String.pipe(Schema.brand("SessionId"));
export type SessionId = typeof SessionId.Type;

export class Project extends Schema.Class<Project, { readonly brand: unique symbol }>("Project")({
  id: ProjectId,
  folder: Schema.String,
}) {}

export class Session extends Schema.Class<Session, { readonly brand: unique symbol }>("Session")({
  id: SessionId,
  projectId: ProjectId,
  /** The number of the Session's newest saved change, 0 while it has none. */
  newestChange: Schema.Int,
  /**
   * When the Session last changed, by the Host's clock. The Host keeps these dates rising,
   * so that of two Sessions the one that changed later always has the later date.
   */
  changedAt: Schema.DateTimeUtcFromMillis,
}) {}

export class HostDescription extends Schema.Class<
  HostDescription,
  { readonly brand: unique symbol }
>("HostDescription")({
  id: HostId,
}) {}

export class ProjectWithSessions extends Schema.Class<
  ProjectWithSessions,
  { readonly brand: unique symbol }
>("ProjectWithSessions")({
  project: Project,
  sessions: Schema.Array(Session),
}) {}

export class AccessRefused extends Schema.TaggedError<
  AccessRefused,
  { readonly brand: unique symbol }
>()("AccessRefused", {
  message: Schema.String,
}) {}

export class FolderRefused extends Schema.TaggedError<
  FolderRefused,
  { readonly brand: unique symbol }
>()("FolderRefused", {
  folder: Schema.String,
  message: Schema.String,
}) {}

export class ProjectNotFound extends Schema.TaggedError<
  ProjectNotFound,
  { readonly brand: unique symbol }
>()("ProjectNotFound", {
  projectId: ProjectId,
}) {}

/** Checks a Client's access before every method. */
export class Access extends RpcMiddleware.Service<Access>()("dm-bench/core/Access", {
  error: AccessRefused,
  requiredForClient: true,
}) {}

export const HostRpcs = RpcGroup.make(
  Rpc.make("DescribeHost", { success: HostDescription }),
  Rpc.make("ListProjects", { success: Schema.Array(ProjectWithSessions) }),
  // The Project for a folder named by its absolute path on the Host machine, made if the
  // folder is no Project yet. A relative path is refused.
  Rpc.make("ProjectForFolder", {
    payload: { folder: Schema.String },
    success: Project,
    error: FolderRefused,
  }),
  Rpc.make("StartSession", {
    payload: { projectId: ProjectId },
    success: Session,
    error: ProjectNotFound,
  }),
).middleware(Access);
