import type { HostId, ListUpdate, SessionId } from "../../shapes.ts";
import type { SessionRef } from "../held.ts";

/**
 * Tells a Session that is gone from one that its Host's list has not told yet, as one just started
 * is for a moment.
 */
export interface ListedSessions {
  readonly isGone: (ref: SessionRef) => boolean;
  /** Takes an update of the Host's list; `known` are Sessions that a whole list must still hold. */
  readonly follow: (hostId: HostId, update: ListUpdate, known: ReadonlyArray<SessionRef>) => void;
  /** Takes for gone each of the Sessions that its Host's list, once told, does not hold. */
  readonly compare: (known: ReadonlyArray<SessionRef>) => void;
}

export const makeListedSessions = (): ListedSessions => {
  const listed = new Map<HostId, Set<SessionId>>();
  const gone = new Map<HostId, Set<SessionId>>();
  const addGone = ({ hostId, sessionId }: SessionRef) =>
    gone.set(hostId, (gone.get(hostId) ?? new Set()).add(sessionId));
  const compare = (known: ReadonlyArray<SessionRef>) => {
    for (const ref of known) {
      if (listed.get(ref.hostId)?.has(ref.sessionId) === false) {
        addGone(ref);
      }
    }
  };
  const list = ({ hostId, sessionId }: SessionRef) => {
    listed.get(hostId)?.add(sessionId);
    gone.get(hostId)?.delete(sessionId);
  };
  return {
    isGone: ({ hostId, sessionId }) => gone.get(hostId)?.has(sessionId) === true,
    compare,
    follow: (hostId, update, known) => {
      if (update._tag === "WholeList") {
        const before = [...(listed.get(hostId) ?? [])].map((sessionId) => ({ hostId, sessionId }));
        listed.set(hostId, new Set());
        for (const { id } of update.projects.flatMap(({ sessions }) => sessions)) {
          list({ hostId, sessionId: id });
        }
        compare([...before, ...known]);
      } else if (update._tag === "SessionStarted" || update._tag === "SessionRowChanged") {
        list({ hostId, sessionId: update.row.id });
      } else if (update._tag === "SessionGone") {
        listed.get(hostId)?.delete(update.sessionId);
        addGone({ hostId, sessionId: update.sessionId });
      }
    },
  };
};
