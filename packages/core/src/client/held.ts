/**
 * What a Client holds about Projects and Sessions, filed under the Host it came from: the
 * Host's id together with the item's id (ADR 0018). It is the list of Projects and Sessions
 * as the Host tells it: whole at every subscribe, then changed by each change of the list.
 */
import { DateTime, Option } from "effect";

import type {
  HostId,
  ListUpdate,
  Project,
  ProjectId,
  SessionId,
  SessionItemId,
  RowTurnEnd,
  SessionRow,
  SessionState,
} from "../shapes.ts";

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
  /** Whether Project Trust is on for the Project itself, as the Host told it last. */
  readonly projectTrust: boolean;
}

export interface HeldSession {
  readonly ref: SessionRef;
  readonly project: ProjectRef;
  /** The Session's title, or null while it has none. */
  readonly title: string | null;
  /** The Session's state as the Host read it from the Session Record. */
  readonly state: SessionState;
  /** The Session Item of its oldest open Harness Request, or null while none waits. */
  readonly openRequest: SessionItemId | null;
  readonly lastActivity: DateTime.Utc;
  /** How and when its newest Turn that ended ended, or null while none has. */
  readonly turnEnd: RowTurnEnd | null;
  /** When the user last saw it, by the Host's clock, or null while the user never has. */
  readonly lastSeen: DateTime.Utc | null;
}

export interface Held {
  /** The Projects the list told, in the order they were added. */
  readonly projects: ReadonlyMap<string, HeldProject>;
  /**
   * The Projects the Host answered with that the list has not told yet, in the order
   * answered. They come after every Project the list told, which they are newer than.
   */
  readonly answered: ReadonlyMap<string, HeldProject>;
  readonly sessions: ReadonlyMap<string, HeldSession>;
  /**
   * The Sessions the list told gone, which an answer of the Host from before, as to a
   * Session's start, never brings back.
   */
  readonly gone: ReadonlySet<string>;
}

export const nothingHeld: Held = {
  projects: new Map(),
  answered: new Map(),
  sessions: new Map(),
  gone: new Set(),
};

const filedUnder = (hostId: HostId, id: string): string => `${hostId}/${id}`;

const projectKey = (ref: ProjectRef): string => filedUnder(ref.hostId, ref.projectId);

export const sessionKey = (ref: SessionRef): string => filedUnder(ref.hostId, ref.sessionId);

const withoutHost = <A extends { readonly ref: { readonly hostId: HostId } }>(
  entries: ReadonlyMap<string, A>,
  hostId: HostId,
): Array<[string, A]> => [...entries].filter(([, entry]) => entry.ref.hostId !== hostId);

export const folderNameOf = (project: HeldProject): string =>
  project.folder.split("/").findLast((part) => part !== "") ?? project.folder;

export const heldProjectOf = (
  hostId: HostId,
  project: { readonly id: ProjectId; readonly folder: string; readonly projectTrust: boolean },
): HeldProject => ({
  ref: { hostId, projectId: project.id },
  folder: project.folder,
  projectTrust: project.projectTrust,
});

export const heldSessionOf = (hostId: HostId, row: SessionRow): HeldSession => ({
  ref: { hostId, sessionId: row.id },
  project: { hostId, projectId: row.projectId },
  title: row.title,
  state: row.state,
  openRequest: row.openRequest,
  lastActivity: row.lastActivity,
  turnEnd: row.turnEnd,
  lastSeen: row.lastSeen,
});

const stillAnswered = (
  answered: ReadonlyMap<string, HeldProject>,
  projects: ReadonlyMap<string, HeldProject>,
) => new Map([...answered].filter(([key]) => !projects.has(key)));

const withProject = (
  projects: ReadonlyMap<string, HeldProject>,
  hostId: HostId,
  project: Project,
): ReadonlyMap<string, HeldProject> => {
  const entry = heldProjectOf(hostId, project);
  return new Map([...projects, [projectKey(entry.ref), entry]]);
};

const holdRow = (held: Held, session: HeldSession): Held => ({
  ...held,
  sessions: new Map([...held.sessions, [sessionKey(session.ref), session]]),
});

/**
 * What is held with an update of a Host's list applied: the complete list replaces what was
 * held of that Host, and leaves other Hosts' items; a change adds or replaces its item, and a
 * Session that is gone is held no more.
 */
export const heldWith = (held: Held, hostId: HostId, update: ListUpdate): Held => {
  switch (update._tag) {
    case "WholeList": {
      const projects = new Map([
        ...withoutHost(held.projects, hostId),
        ...update.projects.map(({ project }) => {
          const entry = heldProjectOf(hostId, project);
          return [projectKey(entry.ref), entry] as const;
        }),
      ]);
      return {
        projects,
        answered: stillAnswered(held.answered, projects),
        gone: held.gone,
        sessions: new Map([
          ...withoutHost(held.sessions, hostId),
          ...update.projects.flatMap(({ sessions }) =>
            sessions.map((row) => {
              const entry = heldSessionOf(hostId, row);
              return [sessionKey(entry.ref), entry] as const;
            }),
          ),
        ]),
      };
    }
    case "ProjectAdded": {
      const projects = withProject(held.projects, hostId, update.project);
      return { ...held, projects, answered: stillAnswered(held.answered, projects) };
    }
    case "ProjectChanged":
      return held.projects.has(projectKey({ hostId, projectId: update.project.id }))
        ? { ...held, projects: withProject(held.projects, hostId, update.project) }
        : held;
    case "SessionStarted":
    case "SessionRowChanged":
      return holdRow(held, heldSessionOf(hostId, update.row));
    case "SessionGone": {
      const gone = sessionKey({ hostId, sessionId: update.sessionId });
      return {
        ...held,
        sessions: new Map([...held.sessions].filter(([key]) => key !== gone)),
        gone: new Set([...held.gone, gone]),
      };
    }
  }
};

/**
 * Holds a Session, and its Project, that the Host answered with, unless the list has already
 * told them or told the Session gone, so that the list's own row is never replaced by an older
 * one. Such a Project waits apart until the list tells it, never ahead of one added before it.
 */
export const holdAnswered = (
  held: Held,
  answered: { readonly session: HeldSession; readonly project?: HeldProject },
): Held => {
  const { project, session } = answered;
  const withProject =
    project === undefined ||
    held.projects.has(projectKey(project.ref)) ||
    held.answered.has(projectKey(project.ref))
      ? held
      : { ...held, answered: new Map([...held.answered, [projectKey(project.ref), project]]) };
  return withProject.sessions.has(sessionKey(session.ref)) ||
    withProject.gone.has(sessionKey(session.ref))
    ? withProject
    : holdRow(withProject, session);
};

export const heldSession = (held: Held, ref: SessionRef): Option.Option<HeldSession> =>
  Option.fromUndefinedOr(held.sessions.get(sessionKey(ref)));

export const heldProject = (held: Held, ref: ProjectRef): Option.Option<HeldProject> =>
  Option.fromUndefinedOr(held.projects.get(projectKey(ref)) ?? held.answered.get(projectKey(ref)));

const newestFirst = (a: HeldSession, b: HeldSession): number =>
  DateTime.toEpochMillis(b.lastActivity) - DateTime.toEpochMillis(a.lastActivity);

const newestOf = (
  held: Held,
  counts: (session: HeldSession) => boolean,
): Option.Option<HeldSession> =>
  Option.fromUndefinedOr([...held.sessions.values()].filter(counts).toSorted(newestFirst)[0]);

/** The Session of one Host with the newest activity, if that Host has any. */
export const latestSession = (held: Held, hostId: HostId): Option.Option<HeldSession> =>
  newestOf(held, (session) => session.ref.hostId === hostId);

const latestSessionIn = (held: Held, project: ProjectRef): Option.Option<HeldSession> =>
  newestOf(held, (session) => projectKey(session.project) === projectKey(project));

/**
 * The Session that is open once the list changed what is held: the one open before, unless
 * the list held it and holds it no more, as after it was deleted; then the Session of its
 * Project with the newest activity, or none when its Project has none left.
 */
export const stillOpen = (
  before: Held,
  after: Held,
  open: Option.Option<SessionRef>,
): Option.Option<SessionRef> =>
  Option.flatMap(open, (ref) =>
    Option.match(heldSession(before, ref), {
      onNone: () => Option.some(ref),
      onSome: (was) =>
        Option.isSome(heldSession(after, ref))
          ? Option.some(ref)
          : Option.map(latestSessionIn(after, was.project), (session) => session.ref),
    }),
  );

export interface ListedProject {
  readonly project: HeldProject;
  /** The Project's Sessions, the one with the newest activity first. */
  readonly sessions: ReadonlyArray<HeldSession>;
}

/**
 * One Host's Projects in the order they were added, each with its Sessions, newest first; a
 * Project the list has not told yet comes last.
 */
export const listedProjects = (held: Held, hostId: HostId): ReadonlyArray<ListedProject> => {
  const sessions = [...held.sessions.values()].toSorted(newestFirst);
  return [...held.projects.values(), ...held.answered.values()].flatMap((project) =>
    project.ref.hostId === hostId
      ? [
          {
            project,
            sessions: sessions.filter(
              (session) => projectKey(session.project) === projectKey(project.ref),
            ),
          },
        ]
      : [],
  );
};
