import { Effect } from "effect";

import type { ItemReported } from "../harness-contract.ts";
import type { SessionItemId } from "../shapes.ts";
import { approvesPlan } from "../turn-items.ts";
import type { StreamSteps } from "./message-reports.ts";
import { turnTakesReports } from "./stream-state.ts";
import type { AnsweredRequest, StreamState } from "./stream-state.ts";
import {
  noteHolder,
  opensARequestOfAnEndedTask,
  taskOfSubagent,
  taskOfSubagentNoted,
} from "./stream-tasks.ts";
import { contradicts, tellEachUnconfirmed, tellUnconfirmed } from "./unconfirmed-answers.ts";

interface ItemSteps extends Pick<StreamSteps, "passedOver" | "stamp" | "whileTaking"> {
  /** Whether the Harness Adapter reports Background Tasks. */
  readonly withTasks: boolean;
  readonly planApproved: Effect.Effect<void>;
  readonly hostStops: () => boolean;
}

/**
 * Saves what the Harness Adapter reports of a Session Item into the Turn that holds it, each report
 * wholly under the permit of `taking`, which the save of the user's answer has too: neither replaces
 * what the other saved, and a word on an answer is never missed.
 */
export const takingItemReports = (
  stream: StreamState,
  { hostStops, passedOver, planApproved, stamp, whileTaking, withTasks }: ItemSteps,
) => {
  const turnThatTakes = () => (turnTakesReports(stream) ? stream.turn.started : undefined);

  // A stopped Harness gives up what it asked and ran. The Host's next start closes both, or keeps a
  // question for its answer (#109), and tells by them whether and how the Turn goes on (#108).
  const staysFromTheHostsStop = (task: SessionItemId | undefined) =>
    hostStops() && !stream.stoppedByUser && (task === undefined || !stream.stopsAsked.has(task));

  const isGivenUpAtTheHostsStop = ({ closing, content, id, subagent }: ItemReported): boolean => {
    switch (content._tag) {
      case "BackgroundTask":
        return closing === "interrupted" && staysFromTheHostsStop(id);
      case "HarnessRequest":
        return (
          closing !== null &&
          content.request.answer === null &&
          staysFromTheHostsStop(taskOfSubagent(stream, subagent)?.task)
        );
      default:
        return false;
    }
  };

  const unlessGivenUpAtTheHostsStop = (report: ItemReported, take: () => Effect.Effect<void>) =>
    whileTaking(Effect.suspend(() => (isGivenUpAtTheHostsStop(report) ? Effect.void : take())));

  const takeTask = (report: ItemReported): Effect.Effect<void> =>
    unlessGivenUpAtTheHostsStop(report, () => {
      const holder = stream.tasks.get(report.id) ?? turnThatTakes();
      const itsRequestsStay = staysFromTheHostsStop(report.id);
      noteHolder(stream, report, holder);
      if (holder === undefined) {
        return passedOver(report);
      }
      const endsWithTheTask = ({ answered }: AnsweredRequest) =>
        report.closing !== null && taskOfSubagent(stream, answered.subagent)?.task === report.id;
      return tellEachUnconfirmed(stream, endsWithTheTask, hostStops()).pipe(
        Effect.andThen(holder.take(report, itsRequestsStay)),
        Effect.andThen(holder.save),
        Effect.andThen(stamp),
        Effect.uninterruptible,
      );
    });

  const answerSettledBy = (report: ItemReported, contradicted: boolean) =>
    Effect.suspend(() => {
      if (contradicted) {
        return tellUnconfirmed(stream, report.id, hostStops());
      }
      if (report.closing !== null) {
        stream.unconfirmed.delete(report.id);
      }
      return Effect.void;
    });

  // Plan turns off in the step that saves its approval, so that a pick made once a Client sees the
  // approval is kept (#94).
  const takeItem = (report: ItemReported): Effect.Effect<void> =>
    unlessGivenUpAtTheHostsStop(report, () => {
      const ofTask = taskOfSubagentNoted(stream, report, withTasks);
      const holder = ofTask?.holder ?? turnThatTakes();
      const answeredIn = stream.unconfirmed.get(report.id)?.holder ?? holder;
      const contradicted = contradicts(report, answeredIn?.answerGiven(report.id) ?? null);
      const settled = answerSettledBy(report, contradicted);
      if (
        holder === undefined ||
        (ofTask !== undefined && opensARequestOfAnEndedTask(stream, report, ofTask))
      ) {
        return Effect.andThen(settled, passedOver(report));
      }
      return settled.pipe(
        Effect.andThen(holder.take(report)),
        Effect.andThen(ofTask === undefined ? Effect.void : holder.save),
        Effect.andThen(stamp),
        Effect.andThen(approvesPlan(report) && !contradicted ? planApproved : Effect.void),
        Effect.uninterruptible,
      );
    });

  return { takeItem, takeTask };
};
