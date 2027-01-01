import { Effect, Schema } from "effect";
import { HostId } from "./ids.ts";

/**
 * Something a Harness can do, as its Harness Adapter declares it: take a message while a Turn
 * runs, into that Turn; run Background Tasks, which go on after the Turn that started them; and
 * take images with a message.
 */
export const Capability = Schema.Literals(["messageWhileTurnRuns", "backgroundTasks", "images"]);
export type Capability = typeof Capability.Type;

export const slashCommandNameOf = (message: string): string | undefined =>
  /^\/([^\s/]+)(?:\s|$)/u.exec(message.trimStart())?.[1];

/**
 * Whether a message starts with a Slash Command (`slashCommandNameOf`). Such a message is not
 * sent into a running Turn.
 */
export const startsWithSlashCommand = (message: string): boolean =>
  slashCommandNameOf(message) !== undefined;

/**
 * The Harness the Host drives, as its Harness Adapter describes it for the interface, with the
 * words the interface's notices need, which only the Harness Adapter knows.
 */
export class HarnessDescription extends Schema.Class<
  HarnessDescription,
  { readonly brand: unique symbol }
>("HarnessDescription")({
  name: Schema.String,
  /** The command that installs the Harness, which the user runs in a terminal. */
  installCommand: Schema.String,
  /** The command that signs the Harness in, which the user runs in a terminal. */
  signInCommand: Schema.String,
  /** The name of the Harness's setting that decides how long it keeps its conversations. */
  conversationRetentionSetting: Schema.String,
  capabilities: Schema.Array(Capability).pipe(Schema.withConstructorDefault(Effect.succeed([]))),
}) {}

export class HostDescription extends Schema.Class<
  HostDescription,
  { readonly brand: unique symbol }
>("HostDescription")({
  id: HostId,
  /** The Harness that sending a message reaches, or null when no Harness Adapter is there. */
  harness: Schema.NullOr(HarnessDescription),
}) {}
