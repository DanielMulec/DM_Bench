import { text } from "@dm-bench/core/texts";
import type { HarnessDescription } from "@dm-bench/core/shapes";
import {
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
} from "@dm-bench/ui/trace";
import { DateTime } from "effect";
import { useEffect, useState } from "react";

import { turnEnded } from "../client.ts";
import type { KeptItem, PanelOpening, ShownTurn } from "../client.ts";
import { DecisionView } from "./decision.tsx";
import { ChangesCard } from "./changes-card.tsx";
import { duration } from "./duration.ts";
import { TaskRow } from "./task-row.tsx";
import { EndOfTurn } from "./turn-end.tsx";
import { turnSummary } from "./turn-summary.ts";
import type { NoticeActions } from "./turn-end.tsx";
import { AnswerTextItem, SentInto, WorkRows } from "./work-rows.tsx";

export type { NoticeActions } from "./turn-end.tsx";

const workingLineTickMs = 1000;

const useNowEachSecond = (): number => {
  const [now, setNow] = useState(() => Date.now());
  // oxlint-disable-next-line dm-bench/no-use-effect -- the device's clock, once a second
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), workingLineTickMs);
    return () => clearInterval(timer);
  }, []);
  return now;
};

const WorkingLine = ({ startedAt }: { readonly startedAt: DateTime.Utc | undefined }) => {
  const now = useNowEachSecond();
  return (
    <p className="mb-2 flex min-h-9 items-center border-b text-sm text-muted-foreground tabular-nums">
      {startedAt === undefined
        ? text("session.working")
        : text("session.workingFor", {
            duration: duration(now - DateTime.toEpochMillis(startedAt)),
          })}
    </p>
  );
};

const KeptInSight = ({
  kept,
  sentInto,
}: {
  readonly kept: KeptItem;
  readonly sentInto: string;
}) => {
  switch (kept.item.content._tag) {
    case "UserMessage":
      return <SentInto item={kept.item} caption={sentInto} />;
    case "BackgroundTask":
      return <TaskRow item={kept.item} task={kept.item.content} />;
    default:
      return <DecisionView {...kept} />;
  }
};

export const TurnView = ({
  shown,
  harness,
  actions,
  onShowChanges,
}: {
  readonly shown: ShownTurn;
  /** The Harness that sending a message reaches, whose words a notice needs; null when none is. */
  readonly harness: HarnessDescription | null;
  readonly actions: NoticeActions;
  readonly onShowChanges: (at: PanelOpening) => void;
}) => {
  const sentInto =
    harness === null
      ? text("session.message.sentWhileWorkingUnnamed")
      : text("session.message.sentWhileWorking", { harness: harness.name });
  if (shown.turn === undefined || !turnEnded(shown)) {
    return (
      <div data-turn={shown.id} data-state="running" className="flex flex-col pt-2">
        <WorkingLine startedAt={shown.turn?.startedAt} />
        <WorkRows rows={shown.work} sentInto={sentInto} />
      </div>
    );
  }
  const { changes, end, id } = shown.turn;
  const summary = turnSummary(shown, harness);
  return (
    <div data-turn={shown.id} data-state="ended" className="flex flex-col pt-1">
      {shown.work.length === 0 ? (
        shown.turn.harnessStarted === null &&
        !shown.kept.some(({ item }) => item.content._tag === "BackgroundTask") ? null : (
          <p className="flex min-h-9 items-center text-sm text-muted-foreground">{summary}</p>
        )
      ) : (
        <TraceCollapsible>
          <TraceCollapsibleTrigger
            quietChevron
            className="group/worked min-h-9 w-full gap-1.5 rounded-none text-sm aria-expanded:mb-2 aria-expanded:border-b"
          >
            {summary}
          </TraceCollapsibleTrigger>
          <TraceCollapsibleContent keepMounted className="mt-0 ml-0 border-l-0 pr-0 pl-0">
            <WorkRows rows={shown.work} sentInto={sentInto} />
          </TraceCollapsibleContent>
        </TraceCollapsible>
      )}
      {shown.kept.map((kept) => (
        <KeptInSight key={kept.item.id} kept={kept} sentInto={sentInto} />
      ))}
      {shown.answer.map((item) => (
        <AnswerTextItem key={item.id} item={item} />
      ))}
      {end === null ? null : <EndOfTurn end={end} harness={harness} actions={actions} />}
      {changes === null || changes.files.length === 0 ? null : (
        <ChangesCard changes={changes} onOpen={(file) => onShowChanges({ turnId: id, file })} />
      )}
    </div>
  );
};
