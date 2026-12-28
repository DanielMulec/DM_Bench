import { assert, describe, it } from "@effect/vitest";
import { DateTime } from "effect";

import {
  HostId,
  Project,
  ProjectAdded,
  ProjectId,
  SessionId,
  SessionRow,
  WholeList,
} from "../shapes.ts";
import {
  heldProjectOf,
  heldSessionOf,
  heldWith,
  holdAnswered,
  listedProjects,
  nothingHeld,
} from "./held.ts";

const hostId = HostId.make("a-host");
const project = (name: string) =>
  new Project({
    id: ProjectId.make(name),
    folder: `/Users/someone/code/${name}`,
    projectTrust: true,
  });
const row = (id: string, projectName: string) =>
  new SessionRow({
    id: SessionId.make(id),
    projectId: ProjectId.make(projectName),
    title: null,
    state: "idle",
    openRequest: null,
    lastActivity: DateTime.makeUnsafe(0),
    turnEnd: null,
    lastSeen: null,
  });

const namesOf = (
  held: typeof nothingHeld,
): ReadonlyArray<readonly [string, ReadonlyArray<string>]> =>
  listedProjects(held, hostId).map(({ project, sessions }) => [
    project.folder.split("/").at(-1) ?? "",
    sessions.map((session): string => session.ref.sessionId),
  ]);

describe("what the Window holds of the list", () => {
  it("keeps a Project the Host answered with after those the list told, until the list tells it in its place", () => {
    // The Host added app and then site; the answer for site arrives before the list tells app.
    const start = heldWith(nothingHeld, hostId, new WholeList({ projects: [] }));
    const answered = holdAnswered(start, {
      project: heldProjectOf(hostId, project("site")),
      session: heldSessionOf(hostId, row("in-site", "site")),
    });
    const appTold = heldWith(answered, hostId, new ProjectAdded({ project: project("app") }));
    const siteTold = heldWith(appTold, hostId, new ProjectAdded({ project: project("site") }));

    assert.deepStrictEqual(namesOf(answered), [["site", ["in-site"]]]);
    assert.deepStrictEqual(namesOf(appTold), [
      ["app", []],
      ["site", ["in-site"]],
    ]);
    assert.deepStrictEqual(namesOf(siteTold), namesOf(appTold));
    assert.strictEqual(siteTold.answered.size, 0);
  });
});
