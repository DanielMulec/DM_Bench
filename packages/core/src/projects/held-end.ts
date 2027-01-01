import { BackgroundTask, HarnessRequest, UserMessage } from "../shapes.ts";
import type { BackgroundTaskKind } from "../shapes.ts";

const agentWork: BackgroundTaskKind = "subagent";

const itemOf = (session: string, holds: string) =>
  `EXISTS (SELECT 1 FROM session_items i WHERE i.session_id = ${session} AND ${holds})`;

const openItem = (kind: { readonly identifier: string }) =>
  `i.kind = '${kind.identifier}' AND i.closing IS NULL`;

export const turnRunsIn = (session: string) =>
  `EXISTS (SELECT 1 FROM turns t WHERE t.session_id = ${session} AND t.end_reason IS NULL)`;

export const taskOpenIn = (session: string) => itemOf(session, openItem(BackgroundTask));

const requestOpenIn = (session: string) => itemOf(session, openItem(HarnessRequest));

const agentWorkOpenIn = (session: string) =>
  itemOf(session, `${openItem(BackgroundTask)} AND i.content ->> '$.kind' = '${agentWork}'`);

const isWakeTurn = (turn: string) =>
  `(${turn}.harness_started IS NOT NULL AND NOT ${itemOf(
    `${turn}.session_id`,
    `i.turn_id = ${turn}.id AND i.kind = '${UserMessage.identifier}'
      AND (i.content ->> '$.backInQueue') IS NOT 1`,
  )})`;

// Orca's rule (#128): a command, a watch or a workflow run may never end, so it holds no Turn of the
// user's, but a Wake Turn, whose Harness it would wake again. An open Harness Request holds it as in
// T3 Code, so that the user is told of the request alone.
export const heldEndCondition = (ended: string) => {
  const session = `${ended}.session_id`;
  return `(${ended}.end_reason IS 'completed'
    AND (${turnRunsIn(session)} OR ${requestOpenIn(session)} OR ${agentWorkOpenIn(session)}
      OR (${isWakeTurn(ended)} AND ${taskOpenIn(session)})))`;
};
