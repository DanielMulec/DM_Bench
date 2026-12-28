import { join } from "node:path";

import { recordingsFolder } from "../../src/recordings.ts";
import { heldOf } from "../held.ts";
import type { JourneyOptions, JourneyResult } from "../journey-types.ts";
import { completedTurn, textOf } from "./check.ts";
import type { Check } from "./check.ts";

/** The message the live check sends with an image of a red circle, under Full access. */
export const describeTheImage = [
  "Describe this image in one short sentence, naming its shape and its colour.",
];

/** The image of a red circle the recordings of an image were made with. */
export const imageOptions: JourneyOptions = {
  permissionMode: "fullAccess",
  images: [join(recordingsFolder, "red-circle.png")],
};

export const imageChecks = (result: JourneyResult): ReadonlyArray<Check> => {
  const { items } = heldOf(result.updates);
  const message = [...items.values()].find((item) => item.content._tag === "UserMessage");
  const images = message?.content._tag === "UserMessage" ? message.content.images : [];
  const answer = [...items.values()].map(textOf).join("").toLowerCase();
  return [
    completedTurn(result),
    [
      "the message was saved with the one image, as a PNG of its size, and Claude Code took it",
      images.length === 1 &&
        images[0]?.type === "image/png" &&
        images[0].size === 206 &&
        message?.rawId === message?.id,
    ],
    [
      "the Model described the image as a red circle",
      answer.includes("red") && answer.includes("circle"),
    ],
    ["no Claude Code process is left after the Host stopped", result.leftAfterStop.length === 0],
  ];
};

/** The message of a Turn whose tool call runs while the image is sent into it. */
export const runTheCommand = [
  "Use the Bash tool once to run the command sleep 5. Then reply with the single word first.",
];

/** The image of a red circle sent into the Turn once its tool call runs, under Full access. */
export const imageIntoTurnOptions: JourneyOptions = {
  permissionMode: "fullAccess",
  sendWhileRunning: {
    text: "Describe this image in one short sentence, naming its shape and its colour.",
    when: "toolRuns",
    images: [join(recordingsFolder, "red-circle.png")],
  },
};

export const imageIntoTurnChecks = (result: JourneyResult): ReadonlyArray<Check> => {
  const { items } = heldOf(result.updates);
  const sent = result.sentIntoId === undefined ? undefined : items.get(result.sentIntoId);
  const images = sent?.content._tag === "UserMessage" ? sent.content.images : [];
  const first = [...items.values()].find((item) => item.content._tag === "UserMessage");
  const answer = [...items.values()].map(textOf).join("").toLowerCase();
  return [
    completedTurn(result, "one Turn ran and ended as completed"),
    [
      "the message sent into the running Turn was saved in that Turn with the one image, as a PNG of its size",
      sent?.turnId === first?.turnId &&
        images.length === 1 &&
        images[0]?.type === "image/png" &&
        images[0].size === 206,
    ],
    [
      "Claude Code took the message with the image under its id",
      sent?.rawId === sent?.id && sent?.closing === "completed",
    ],
    [
      "the Model described the image sent into the running Turn as a red circle",
      answer.includes("red") && answer.includes("circle"),
    ],
    ["no Claude Code process is left after the Host stopped", result.leftAfterStop.length === 0],
  ];
};
