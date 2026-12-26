/**
 * What a Client holds about Projects and Sessions, filed under the Host it came from: the
 * Host's id together with the item's id (ADR 0018).
 */
import { DateTime, Option } from "effect";

import type { HostId, ProjectId, ProjectWithSessions, Session, SessionId } from "../shapes.ts";

export interface ProjectRef {
  readonly hostId: HostId;
  readonly projectId: ProjectId;
}

export interface SessionRef {
  readonly hostId: HostId;
  readonly sessionId: SessionId;
}

export interface HeldProject {
  readonly ref: ProjectRef;
  readonly folder: string;
}

export interface HeldSession {
  readonly ref: SessionRef;
  readonly project: ProjectRef;
  readonly changedAt: DateTime.Utc;
}

export interface Held {
  readonly projects: ReadonlyMap<string, HeldProject>;
  readonly sessions: ReadonlyMap<string, HeldSession>;
}

export const nothingHeld: Held = { projects: new Map(), sessions: new Map() };

const filedUnder = (hostId: HostId, id: string): string => `${hostId}/${id}`;

export const projectKey = (ref: ProjectRef): string => filedUnder(ref.hostId, ref.projectId);

export const sessionKey = (ref: SessionRef): string => filedUnder(ref.hostId, ref.sessionId);

export const sameSession = (a: SessionRef, b: SessionRef): boolean =>
  sessionKey(a) === sessionKey(b);

const withoutHost = <A extends { readonly ref: { readonly hostId: HostId } }>(
  entries: ReadonlyMap<string, A>,
  hostId: HostId,
): Array<[string, A]> => [...entries].filter(([, entry]) => entry.ref.hostId !== hostId);

/** A Project as a Host reported it, filed under that Host. */
export const heldProjectOf = (
  hostId: HostId,
  project: { readonly id: ProjectId; readonly folder: string },
): HeldProject => ({ ref: { hostId, projectId: project.id }, folder: project.folder });

/** A Session as a Host reported it, filed under that Host. */
export const heldSessionOf = (hostId: HostId, session: Session): HeldSession => ({
  ref: { hostId, sessionId: session.id },
  project: { hostId, projectId: session.projectId },
  changedAt: session.changedAt,
});

/** Replaces what is held of one Host with what that Host listed, leaving other Hosts' items. */
export const holdListing = (
  held: Held,
  hostId: HostId,
  listing: ReadonlyArray<ProjectWithSessions>,
): Held => {
  const projects = listing.map(({ project }) => heldProjectOf(hostId, project));
  const sessions = listing.flatMap(({ sessions }) =>
    sessions.map((session) => heldSessionOf(hostId, session)),
  );
  return {
    projects: new Map([
      ...withoutHost(held.projects, hostId),
      ...projects.map((project) => [projectKey(project.ref), project] as const),
    ]),
    sessions: new Map([
      ...withoutHost(held.sessions, hostId),
      ...sessions.map((session) => [sessionKey(session.ref), session] as const),
    ]),
  };
};

/** Adds or replaces one Project and one of its Sessions. */
export const holdSession = (held: Held, project: HeldProject, session: HeldSession): Held => ({
  projects: new Map([...held.projects, [projectKey(project.ref), project]]),
  sessions: new Map([...held.sessions, [sessionKey(session.ref), session]]),
});

export const heldSession = (held: Held, ref: SessionRef): Option.Option<HeldSession> =>
  Option.fromUndefinedOr(held.sessions.get(sessionKey(ref)));

export const heldProject = (held: Held, ref: ProjectRef): Option.Option<HeldProject> =>
  Option.fromUndefinedOr(held.projects.get(projectKey(ref)));

/** The Session of one Host that changed last, if that Host has any. */
export const latestSession = (held: Held, hostId: HostId): Option.Option<HeldSession> =>
  [...held.sessions.values()]
    .filter((session) => session.ref.hostId === hostId)
    .reduce<Option.Option<HeldSession>>(
      (latest, session) =>
        Option.isSome(latest) && DateTime.isGreaterThan(latest.value.changedAt, session.changedAt)
          ? latest
          : Option.some(session),
      Option.none(),
    );
