import type { ItemWrite } from "../session-records/changes.ts";
import { answeredRequest, HarnessRequest } from "../shapes.ts";
import type { RequestAnswer } from "../shapes.ts";

/** The Harness Request's Session Item as an answer closes it, whichever way the answer goes. */
export const answeredItem = (
  item: ItemWrite,
  request: HarnessRequest["request"],
  answer: RequestAnswer,
): ItemWrite => ({
  ...item,
  closing: "completed",
  content: new HarnessRequest({ request: answeredRequest(request, answer) }),
});
