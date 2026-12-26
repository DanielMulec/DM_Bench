/**
 * The channel between the Window and the Shell. It carries only what exists on the Host
 * machine alone: the Host's address with the Window's access, and the folder picker
 * (ADR 0005). Nothing about a Project, a Session or a Harness goes through it.
 */
import { Context, Effect, Layer, Option, Redacted, Schema } from "effect";

import type { HostAddress } from "./connection.ts";

/** The channel as the Shell offers it to the Window's page. */
export interface ShellChannel {
  /** The Host's address, such as `ws://127.0.0.1:4100/connection`, with the Window's access. */
  readonly hostAddress: () => Promise<{ readonly url: string; readonly access: string }>;
  /** Opens the system's folder picker: the absolute path of the picked folder, or null. */
  readonly pickFolder: () => Promise<string | null>;
}

/** The name under which the Shell offers its channel on the page's global object. */
export const shellChannelName = "dmBenchShell";

export class ShellFailed extends Schema.TaggedError<
  ShellFailed,
  { readonly brand: unique symbol }
>()("ShellFailed", {
  message: Schema.String,
}) {}

const OfferedAddress = Schema.Struct({ url: Schema.String, access: Schema.String });
const PickedFolder = Schema.NullOr(Schema.String);

const ask = <S extends Schema.Top, A>(what: string, schema: S, call: () => Promise<A>) =>
  Effect.tryPromise({
    try: call,
    catch: (cause) => new ShellFailed({ message: `The Shell could not ${what}: ${String(cause)}` }),
  }).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(schema)),
    Effect.mapError((cause) =>
      cause._tag === "ShellFailed"
        ? cause
        : new ShellFailed({ message: `The Shell answered ${what} with ${cause.message}` }),
    ),
  );

/** The Shell's channel as the Client's code uses it. */
export class Shell extends Context.Service<
  Shell,
  {
    readonly hostAddress: Effect.Effect<HostAddress, ShellFailed>;
    /** The folder the user picked, or none when the picker was closed without one. */
    readonly pickFolder: Effect.Effect<Option.Option<string>, ShellFailed>;
  }
>()("dm-bench/core/client/Shell") {
  static readonly layer = (channel: ShellChannel) => Layer.succeed(Shell)(overChannel(channel));

  /** The channel the Shell offers on the page's global object. */
  static readonly ofPage = Layer.sync(Shell)(() => {
    const offered: unknown = Object.getOwnPropertyDescriptor(globalThis, shellChannelName)?.value;
    return isShellChannel(offered) ? overChannel(offered) : withoutChannel;
  });
}

const overChannel = (channel: ShellChannel): Shell["Service"] => ({
  hostAddress: ask("give the Host's address", OfferedAddress, () => channel.hostAddress()).pipe(
    Effect.map(({ access, url }) => ({ url, access: Redacted.make(access) })),
  ),
  pickFolder: ask("open the folder picker", PickedFolder, () => channel.pickFolder()).pipe(
    Effect.map(Option.fromNullishOr),
  ),
});

const isShellChannel = (value: unknown): value is ShellChannel =>
  typeof value === "object" &&
  value !== null &&
  "hostAddress" in value &&
  typeof value.hostAddress === "function" &&
  "pickFolder" in value &&
  typeof value.pickFolder === "function";

const noChannel = new ShellFailed({
  message: `The page has no channel to the Shell under the name ${shellChannelName}.`,
});

const withoutChannel: Shell["Service"] = {
  hostAddress: Effect.fail(noChannel),
  pickFolder: Effect.fail(noChannel),
};
