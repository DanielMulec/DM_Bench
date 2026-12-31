import { connectToHost } from "@dm-bench/core/client";
import type { HostClient } from "@dm-bench/core/client";
import { SessionItemId } from "@dm-bench/core/shapes";
import type { SessionId } from "@dm-bench/core/shapes";
import { Effect, Redacted, Stream } from "effect";

import { settingsTold } from "./declarations.ts";
import type { RunningHost } from "./hosts.ts";

/** Asks the Host as a Client does, over the same connection code the Window uses. */
export const askHost = <A, E>(
  host: RunningHost,
  ask: (client: HostClient) => Effect.Effect<A, E>,
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.flatMap(connectToHost({ url: host.url, access: Redacted.make(host.access) }), ask),
    ),
  );

export const listOf = async (host: RunningHost) => {
  const head = await askHost(host, (client) => client.OpenList().pipe(Stream.runHead));
  return head._tag === "Some" && head.value._tag === "WholeList" ? head.value.projects : [];
};

/** Each Project's folder with the ids of its Sessions, the oldest activity first. */
export const sessionsOf = async (host: RunningHost) =>
  (await listOf(host)).map(({ project, sessions }) => ({
    folder: project.folder,
    sessions: sessions.map((session) => session.id).toReversed(),
  }));

export const hostIdOf = async (host: RunningHost) =>
  (await askHost(host, (client) => client.DescribeHost())).id;

export const startSessions = (host: RunningHost, folders: ReadonlyArray<string>) =>
  askHost(host, (client) =>
    Effect.forEach(folders, (folder) =>
      Effect.flatMap(client.ProjectForFolder({ folder }), (project) =>
        client.StartSession({ projectId: project.id }),
      ),
    ),
  );

export const savedSession = async (host: RunningHost, sessionId: SessionId) => {
  const head = await askHost(host, (client) =>
    client.OpenSession({ sessionId }).pipe(Stream.runHead),
  );
  return head._tag === "Some" && head.value._tag === "WholeSession" ? head.value : undefined;
};

export type SavedSession = NonNullable<Awaited<ReturnType<typeof savedSession>>>;

export const harnessOf = async (host: RunningHost) => {
  const { harness } = await askHost(host, (client) => client.DescribeHost());
  if (harness === null) {
    throw new Error("The Host has no Harness.");
  }
  return harness;
};

export const settingsOfSession = async (host: RunningHost, sessionId: SessionId) => {
  const head = await settingsTold(host, sessionId);
  return head._tag === "Some" ? head.value.settings : undefined;
};

/** Has another Client queue messages in the Session, whose Turn runs. */
export const queueByHost = async (
  host: RunningHost,
  sessionId: SessionId,
  texts: ReadonlyArray<string>,
) => {
  for (const each of texts) {
    const itemId = SessionItemId.make(crypto.randomUUID());
    await askHost(host, (client) =>
      client.SendMessage({ sessionId, itemId, text: each, queue: true }),
    );
  }
};

export const titleAtHost = async (host: RunningHost, sessionId: SessionId) =>
  (await listOf(host)).flatMap(({ sessions }) => sessions).find((row) => row.id === sessionId)
    ?.title;

export const hostHolds = async (host: RunningHost, sessionId: string) =>
  (await listOf(host)).some(({ sessions }) => sessions.some((row) => row.id === sessionId));
