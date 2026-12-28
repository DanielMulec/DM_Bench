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
