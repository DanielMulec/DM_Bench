import type { HostId, ListUpdate, SessionId } from "../../shapes.ts";
import { sessionKey } from "../held.ts";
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
  const gone = new Set<string>();
  const compare = (known: ReadonlyArray<SessionRef>) => {
    for (const ref of known) {
      if (listed.get(ref.hostId)?.has(ref.sessionId) === false) {
        gone.add(sessionKey(ref));
      }
    }
  };
  const list = (ref: SessionRef) => {
    listed.get(ref.hostId)?.add(ref.sessionId);
    gone.delete(sessionKey(ref));
  };
  return {
    isGone: (ref) => gone.has(sessionKey(ref)),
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
        gone.add(sessionKey({ hostId, sessionId: update.sessionId }));
      }
    },
  };
};
