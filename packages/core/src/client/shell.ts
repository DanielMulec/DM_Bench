/**
 * The channel between the Window and the Shell. It carries only what exists on the Host
 * machine alone: the Host's address with the Window's access, the folder picker, whether the
 * Window is visible and in front, and system notifications with the clicks on them (ADR
 * 0005). Nothing about a Project, a Session or a Harness goes through it: a notification is a
 * text the Client made and a tag it hands back, and the Shell acts on neither.
 */
import { Cause, Context, Effect, Layer, Option, Queue, Redacted, Schema, Stream } from "effect";

import type { HostAddress } from "./connection.ts";

/** The channel as the Shell offers it to the Window's page. */
export interface ShellChannel {
  /** The Host's address, such as `ws://127.0.0.1:4100/connection`, with the Window's access. */
  readonly hostAddress: () => Promise<{ readonly url: string; readonly access: string }>;
  /** Opens the system's folder picker: the absolute path of the picked folder, or null. */
  readonly pickFolder: () => Promise<string | null>;
  /**
   * Follows whether the Window is visible and in front, as the Shell tells it without being
   * asked: the listener is told what the Shell told last, if it told anything yet, and again
   * at every change. It gives back what stops following.
   */
  readonly followWindowInFront: (listener: (inFront: unknown) => void) => () => void;
  /** Shows a system notification, with the tag that a click on it hands back. */
  readonly showNotification: (notification: SystemNotification) => Promise<void>;
  /**
   * Follows the clicks on the system notifications the page asked for: the listener is told
   * each clicked notification's tag, once the Shell has shown the Window and brought it to
   * the front. It gives back what stops following.
   */
  readonly followNotificationClicks: (listener: (tag: unknown) => void) => () => void;
}

/** A system notification as the Client asks the Shell for it. */
export const SystemNotification = Schema.Struct({
  title: Schema.String,
  body: Schema.String,
  /** What a click on the notification hands back to the Client. */
  tag: Schema.String,
});
export type SystemNotification = typeof SystemNotification.Type;

/** Whether a told value is a system notification as the Client asks for one. */
export const isSystemNotification = Schema.is(SystemNotification);

/** The name under which the Shell offers its channel on the page's global object. */
export const shellChannelName = "dmBenchShell";

/** The Shell failed to do what it was asked, or gave an answer of the wrong form. */
export class ShellFailed extends Schema.TaggedError<
  ShellFailed,
  { readonly brand: unique symbol }
>()("ShellFailed", {
  /** What the Shell's channel reported, as it reported it. */
  detail: Schema.String,
}) {}

/** The page has no channel to the Shell, as when it is opened in a browser of its own. */
export class NoShellChannel extends Schema.TaggedError<
  NoShellChannel,
  { readonly brand: unique symbol }
>()("NoShellChannel", {}) {}

const OfferedAddress = Schema.Struct({ url: Schema.String, access: Schema.String });
const PickedFolder = Schema.NullOr(Schema.String);
const isInFront = Schema.is(Schema.Boolean);
const isTag = Schema.is(Schema.String);

const ask = <S extends Schema.Top, A>(schema: S, call: () => Promise<A>) =>
  Effect.tryPromise({
    try: call,
    catch: (cause) => new ShellFailed({ detail: String(cause) }),
  }).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(schema)),
    Effect.mapError((cause) =>
      cause._tag === "ShellFailed" ? cause : new ShellFailed({ detail: cause.message }),
    ),
  );

/** The Shell's channel as the Client's code uses it. */
export class Shell extends Context.Service<
  Shell,
  {
    readonly hostAddress: Effect.Effect<HostAddress, ShellFailed | NoShellChannel>;
    /** The folder the user picked, or none when the picker was closed without one. */
    readonly pickFolder: Effect.Effect<Option.Option<string>, ShellFailed | NoShellChannel>;
    /**
     * Whether the Window is visible and in front: now, then at every change. A told value
     * that is no such answer ends it.
     */
    readonly windowInFront: Stream.Stream<boolean, ShellFailed | NoShellChannel>;
    readonly showNotification: (
      notification: SystemNotification,
    ) => Effect.Effect<void, ShellFailed | NoShellChannel>;
    /**
     * The tag of each notification the user clicked, once the Window is in front. A told
     * value that is no tag ends it.
     */
    readonly notificationClicks: Stream.Stream<string, ShellFailed | NoShellChannel>;
  }
>()("dm-bench/core/client/Shell") {
  static readonly layer = (channel: ShellChannel) => Layer.succeed(Shell)(overChannel(channel));

  /** The channel the Shell offers on the page's global object. */
  static readonly ofPage = Layer.sync(Shell)(() => {
    const offered: unknown = Object.getOwnPropertyDescriptor(globalThis, shellChannelName)?.value;
    return isShellChannel(offered) ? overChannel(offered) : withoutChannel;
  });
}

// What the Shell tells without being asked, through a channel's follow: each told value is
// checked as it arrives, and one that is not what `is` takes ends the stream there; of
// checked values that wait, the newest are kept.
const followed = <A>(
  follow: (listener: (told: unknown) => void) => () => void,
  is: (told: unknown) => told is A,
) =>
  Stream.callback<A, ShellFailed>(
    (queue) =>
      Effect.acquireRelease(
        Effect.try({
          try: () =>
            follow((told) => {
              if (is(told)) {
                Queue.offerUnsafe(queue, told);
              } else {
                Queue.failCauseUnsafe(
                  queue,
                  Cause.fail(new ShellFailed({ detail: `The Shell told ${String(told)}.` })),
                );
              }
            }),
          catch: (cause) => new ShellFailed({ detail: String(cause) }),
        }),
        (stop) => Effect.sync(stop),
      ),
    { bufferSize: 16, strategy: "sliding" },
  );

const overChannel = (channel: ShellChannel): Shell["Service"] => ({
  hostAddress: ask(OfferedAddress, () => channel.hostAddress()).pipe(
    Effect.map(({ access, url }) => ({ url, access: Redacted.make(access) })),
  ),
  pickFolder: ask(PickedFolder, () => channel.pickFolder()).pipe(Effect.map(Option.fromNullishOr)),
  windowInFront: followed((listener) => channel.followWindowInFront(listener), isInFront),
  showNotification: (notification) =>
    ask(Schema.Void, () => channel.showNotification(notification)),
  notificationClicks: followed((listener) => channel.followNotificationClicks(listener), isTag),
});

const isShellChannel = (value: unknown): value is ShellChannel =>
  typeof value === "object" &&
  value !== null &&
  "hostAddress" in value &&
  typeof value.hostAddress === "function" &&
  "pickFolder" in value &&
  typeof value.pickFolder === "function" &&
  "followWindowInFront" in value &&
  typeof value.followWindowInFront === "function" &&
  "showNotification" in value &&
  typeof value.showNotification === "function" &&
  "followNotificationClicks" in value &&
  typeof value.followNotificationClicks === "function";

const withoutChannel: Shell["Service"] = {
  hostAddress: Effect.fail(new NoShellChannel()),
  pickFolder: Effect.fail(new NoShellChannel()),
  windowInFront: Stream.fail(new NoShellChannel()),
  showNotification: () => Effect.fail(new NoShellChannel()),
  notificationClicks: Stream.fail(new NoShellChannel()),
};
