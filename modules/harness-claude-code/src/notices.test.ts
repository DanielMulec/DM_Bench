import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { NotSignedIn, UsageLimit } from "@dm-bench/core/shapes";
import type { StopReason } from "@dm-bench/core/shapes";
import { assert, describe, it } from "@effect/vitest";
import { DateTime, Effect, Option, Stream } from "effect";

import type { AgentSdk } from "./host.ts";
import {
  entriesOf,
  readRecording,
  recordedMessages,
  recordingThrough,
  replayEntries,
  replayRecording,
} from "./recordings.ts";
import type { Entry } from "./recordings.ts";
import { isMessage } from "./replay/format.ts";
import { tidied } from "./scrubbing.ts";
import type { SignIn, SignInVariable } from "./sign-in.ts";
import { withoutTitles } from "./test-support/adapters.ts";
import {
  connect,
  hostOn,
  playUntil,
  send,
  startSession,
  throwawayDataFolder,
  turnsEnded,
} from "./test-support/next-message.ts";
import { Translation } from "./translation.ts";

const resetOfFiveHours = 1_798_351_200;
const resetOfTheWeek = 1_798_696_800;
const limitUntil = (seconds: number) =>
  new UsageLimit({ resetsAt: DateTime.makeUnsafe(seconds * 1000) });
const notSignedIn = new NotSignedIn({});

interface ErrorFields {
  readonly api_error?: string;
  readonly api_error_code?: string;
  readonly api_error_type?: string;
  readonly api_error_status?: unknown;
}
type ResultFields = Pick<ErrorFields, "api_error_status"> & {
  readonly terminal_reason?: string | null | undefined;
};
type LimitInfo = Extract<SDKMessage, { type: "rate_limit_event" }>["rate_limit_info"];
type Limit = Omit<LimitInfo, "rateLimitType" | "resetsAt"> & {
  readonly rateLimitType?: string;
  readonly resetsAt?: number | null;
};

const withFields = (message: SDKMessage, fields: object): SDKMessage => {
  const changed: unknown = { ...message, ...fields };
  return isMessage(changed) ? changed : assert.fail("The changed message is no message.");
};

const messagesOf = (recording: string): ReadonlyArray<SDKMessage> =>
  readRecording(recording).flatMap((entry) => ("out" in entry ? [entry.out] : []));

const endAfter = (translation: Translation, messages: ReadonlyArray<SDKMessage>) => {
  const end = messages
    .flatMap((message) => translation.read(message))
    .find((report) => report._tag === "TurnEnded");
  return end?._tag === "TurnEnded" ? end : assert.fail("The Turn did not end.");
};

const translationOn = (signIn?: Omit<SignIn, "keySource">) => {
  const translation = new Translation("a-message", false, [], () => 0);
  if (signIn !== undefined) {
    translation.signsInAs(signIn);
  }
  return translation;
};

const endOnHost = Effect.fnUntraced(function* (recording: string, sdk: AgentSdk) {
  const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, sdk, {}, withoutTitles));
  const sessionId = yield* startSession(client, recording);
  const [message = ""] = recordedMessages(recording);
  yield* send(client, sessionId, message);
  const { turns } = yield* playUntil(client, sessionId, turnsEnded(1));
  return turns[0]?.end ?? assert.fail("The Turn did not end.");
});

const busyWords = "API Error: Request rejected (429) · Too many requests at once.";
const limitWords = "You've hit your limit · resets 3pm (Asia/Tokyo)";

const refusedSignIn = (known: Pick<SignIn, "account" | "variables">): AgentSdk => {
  const sdk = replayRecording("failing-turn", {
    edit: (lines) =>
      lines.map((line) =>
        "out" in line && (line.out.type === "assistant" || line.out.type === "result")
          ? {
              ...line,
              out: withFields(line.out, { api_error: undefined, api_error_status: 401 }),
            }
          : line,
      ),
  });
  return {
    ...sdk,
    query: (params) =>
      Effect.map(sdk.query(params), (running) => ({
        ...running,
        signInVariables: known.variables,
        startUpAnswer: Effect.succeed(
          known.account === undefined
            ? Option.none()
            : Option.some({ models: [], account: known.account }),
        ),
      })),
  };
};

describe("the notice a failed Turn of a recording gets in the Host", () => {
  const recorded: ReadonlyArray<readonly [string, string, string, StopReason | null]> = [
    ["no notice while extra usage covers the limit", "usage-limit-extra-usage", busyWords, null],
    ["no notice once the limit was lifted", "usage-limit-lifted", busyWords, null],
    [
      "the limit that still stands once another was lifted",
      "usage-limit-of-two",
      limitWords,
      limitUntil(resetOfFiveHours),
    ],
    [
      "no notice after an HTTP 403",
      "access-refused",
      "API Error: 403 Your organization does not allow this request.",
      null,
    ],
  ];
  for (const [what, recording, words, stopReason] of recorded) {
    it.effect(`is ${what}, beside Claude Code's own words`, () =>
      Effect.gen(function* () {
        const end = yield* endOnHost(recording, replayRecording(recording));

        assert.deepStrictEqual(
          [end.reason, end.message, end.stopReason],
          ["failed", words, stopReason],
        );
      }),
    );
  }

  const known: ReadonlyArray<
    readonly [string, Pick<SignIn, "account" | "variables">, StopReason | null]
  > = [
    ["a sign-in with Anthropic", { account: undefined, variables: new Set() }, notSignedIn],
    [
      "another provider in the start-up answer",
      { account: { apiProvider: "bedrock" }, variables: new Set() },
      null,
    ],
    [
      "a base URL in the environment",
      { account: { apiProvider: "firstParty" }, variables: new Set(["ANTHROPIC_BASE_URL"]) },
      null,
    ],
  ];
  for (const [what, signIn, stopReason] of known) {
    it.effect(
      `is ${stopReason === null ? "none" : "the sign-in notice"} for a 401 under ${what}`,
      () =>
        Effect.gen(function* () {
          const end = yield* endOnHost("failing-turn", refusedSignIn(signIn));

          assert.deepStrictEqual(
            [end.reason, end.message, end.stopReason],
            ["failed", "Not logged in · Please run /login", stopReason],
          );
        }),
    );
  }
});

const startUpAnswerFirstHadAtTheResult = (sdk: AgentSdk): AgentSdk => ({
  ...sdk,
  query: (params) =>
    Effect.map(sdk.query(params), (running) => {
      let isAtTheResult = false;
      return {
        ...running,
        startUpAnswer: Effect.suspend(() =>
          isAtTheResult ? running.startUpAnswer : Effect.succeedNone,
        ),
        messages: running.messages.pipe(
          Stream.tap((message) =>
            Effect.sync(() => {
              isAtTheResult = message.type === "result";
            }),
          ),
        ),
      };
    }),
});

describe("a recording of a failed sign-in, played again", () => {
  const firstParty = { apiProvider: "firstParty" };
  const cases: ReadonlyArray<
    readonly [string, Pick<SignIn, "account" | "variables">, StopReason | null]
  > = [
    ["a sign-in with Anthropic", { account: firstParty, variables: new Set() }, notSignedIn],
    [
      "a base URL in the environment alone",
      { account: firstParty, variables: new Set(["ANTHROPIC_BASE_URL"]) },
      null,
    ],
    [
      "another provider, which the start-up answer tells no earlier than the result",
      { account: { apiProvider: "bedrock" }, variables: new Set() },
      null,
    ],
    [
      "a provider whose name the recorder does not write down",
      { account: { apiProvider: "a-name-nobody-knows" }, variables: new Set() },
      null,
    ],
  ];
  for (const [what, signIn, stopReason] of cases) {
    it.effect(`gets the notice it got as it was recorded, under ${what}`, () =>
      Effect.gen(function* () {
        const entries: Array<Entry> = [];
        const live = recordingThrough(
          startUpAnswerFirstHadAtTheResult(refusedSignIn(signIn)),
          entries,
        );
        const recorded = yield* endOnHost("failing-turn", live);
        const file = entries
          .flatMap((entry) => tidied(entry))
          .map((line) => JSON.stringify(line))
          .join("\n");
        const played = yield* endOnHost(
          "failing-turn",
          replayEntries("failing-turn, recorded again", entriesOf(file)),
        );

        assert.deepStrictEqual(
          [recorded.stopReason, played.stopReason, played.message],
          [stopReason, stopReason, recorded.message],
        );
      }),
    );
  }
});

const limitedTurn = (changes: {
  readonly limits?: ReadonlyArray<Limit>;
  readonly result?: ResultFields;
  readonly error?: string;
}): ReadonlyArray<SDKMessage> =>
  messagesOf("usage-limit").flatMap((message) => {
    switch (message.type) {
      case "rate_limit_event":
        return (changes.limits ?? [message.rate_limit_info]).map((info) =>
          withFields(message, { rate_limit_info: info }),
        );
      case "assistant":
        return [withFields(message, { error: changes.error ?? "rate_limit" })];
      case "result":
        return [withFields(message, changes.result ?? {})];
      default:
        return [message];
    }
  });

const fiveHours: Limit = {
  status: "rejected",
  rateLimitType: "five_hour",
  resetsAt: resetOfFiveHours,
};
const week: Limit = { status: "rejected", rateLimitType: "seven_day", resetsAt: resetOfTheWeek };

describe("which rejections of a usage limit stand", () => {
  const cases: ReadonlyArray<readonly [string, ReadonlyArray<Limit>, StopReason | null]> = [
    ["one that stands", [fiveHours], limitUntil(resetOfFiveHours)],
    ["one while extra usage is allowed", [{ ...fiveHours, overageStatus: "allowed" }], null],
    [
      "one while extra usage is allowed with a warning",
      [{ ...fiveHours, overageStatus: "allowed_warning" }],
      null,
    ],
    ["one while the account uses extra usage", [{ ...fiveHours, isUsingOverage: true }], null],
    ["one while extra usage is in use", [{ ...fiveHours, overageInUse: true }], null],
    [
      "one with extra usage rejected too",
      [{ ...fiveHours, overageStatus: "rejected", isUsingOverage: false, overageInUse: false }],
      limitUntil(resetOfFiveHours),
    ],
    ["one allowed later", [fiveHours, { ...fiveHours, status: "allowed" }], null],
    [
      "one allowed later with a warning",
      [fiveHours, { ...fiveHours, status: "allowed_warning" }],
      null,
    ],
    ["one covered later by extra usage", [fiveHours, { ...fiveHours, isUsingOverage: true }], null],
    [
      "one whose allowing message names another limit",
      [fiveHours, { ...week, status: "allowed" }],
      limitUntil(resetOfFiveHours),
    ],
    [
      "one whose allowing message names no limit",
      [fiveHours, { status: "allowed" }],
      limitUntil(resetOfFiveHours),
    ],
    ["the later of two, reported first", [week, fiveHours], limitUntil(resetOfTheWeek)],
    ["the later of two, reported last", [fiveHours, week], limitUntil(resetOfTheWeek)],
    [
      "the one left of two",
      [fiveHours, week, { ...week, status: "allowed" }],
      limitUntil(resetOfFiveHours),
    ],
    [
      "one that names no limit",
      [{ status: "rejected", resetsAt: resetOfFiveHours }],
      limitUntil(resetOfFiveHours),
    ],
    [
      "one that names no limit, allowed later",
      [{ status: "rejected", resetsAt: resetOfFiveHours }, { status: "allowed" }],
      null,
    ],
    [
      "one rejected again without a reset time",
      [fiveHours, { status: "rejected", rateLimitType: "five_hour" }],
      null,
    ],
    [
      "one rejected again with null for a reset time",
      [fiveHours, { ...fiveHours, resetsAt: null }],
      null,
    ],
    [
      "one left beside another that is rejected again without a reset time",
      [fiveHours, week, { status: "rejected", rateLimitType: "seven_day" }],
      limitUntil(resetOfFiveHours),
    ],
    [
      "one named `unnamed`, when one that names no limit is allowed",
      [{ ...fiveHours, rateLimitType: "unnamed" }, { status: "allowed" }],
      limitUntil(resetOfFiveHours),
    ],
  ];
  for (const [what, limits, stopReason] of cases) {
    it(`${stopReason === null ? "counts for nothing" : "names the limit"}: ${what}`, () => {
      const end = endAfter(translationOn(), limitedTurn({ limits }));

      assert.deepStrictEqual([end.message, end.stopReason], [limitWords, stopReason]);
    });
  }

  it("does not carry a rejection into the next Turn", () => {
    const translation = translationOn();
    const stands = endAfter(translation, limitedTurn({}));
    translation.turnHandedIn("the-next-message");

    const next = endAfter(translation, limitedTurn({ limits: [] }));

    assert.deepStrictEqual(
      [stands.stopReason, next.stopReason],
      [limitUntil(resetOfFiveHours), null],
    );
  });
});

describe("which failure is a usage limit while a rejection stands", () => {
  const stands = limitUntil(resetOfFiveHours);
  const cases: ReadonlyArray<readonly [string, ResultFields, StopReason | null]> = [
    ["an HTTP 429", { api_error_status: 429 }, stands],
    ["no status given", { api_error_status: null }, stands],
    ["a field for the status missing", { api_error_status: undefined }, stands],
    ["an HTTP 500", { api_error_status: 500 }, null],
    ["an HTTP 403", { api_error_status: 403 }, null],
    ["an end without a name", { terminal_reason: undefined }, stands],
    ["an HTTP 429 and null for an end", { api_error_status: 429, terminal_reason: null }, stands],
    ["an end at a blocking limit", { terminal_reason: "blocking_limit" }, stands],
    ["an end at the most turns", { terminal_reason: "max_turns" }, null],
    ["an end at a model's error", { terminal_reason: "model_error" }, null],
  ];
  for (const [what, result, stopReason] of cases) {
    it(`${what}: ${stopReason === null ? "no" : "yes"}`, () => {
      const end = endAfter(translationOn(), limitedTurn({ result }));

      assert.deepStrictEqual([end.message, end.stopReason], [limitWords, stopReason]);
    });
  }

  it("never one with a failed sign-in, whether signing in mends it or not", () => {
    const error = "authentication_failed";
    const mended = limitedTurn({ error, result: { api_error_status: null } });
    const elsewhere = { account: { apiProvider: "vertex" }, variables: new Set<never>() };

    assert.deepStrictEqual(
      [
        endAfter(translationOn(), mended).stopReason,
        endAfter(translationOn(elsewhere), mended).stopReason,
      ],
      [notSignedIn, null],
    );
  });
});

const signInFailure = (
  told: { readonly fields?: ErrorFields; readonly words?: string },
  init: { readonly apiKeySource?: unknown } = {},
): ReadonlyArray<SDKMessage> =>
  messagesOf("failing-turn").map((message) => {
    const fields = { api_error: undefined, api_error_status: undefined, ...told.fields };
    const words = told.words ?? "Failed to authenticate.";
    if (message.type === "assistant") {
      const content = [{ type: "text", text: words }];
      return withFields(message, { ...fields, message: { ...message.message, content } });
    }
    if (message.type === "result") {
      return withFields(message, { ...fields, result: words });
    }
    return message.type === "system" && message.subtype === "init"
      ? withFields(message, init)
      : message;
  });

const withAnthropic = { account: { apiProvider: "firstParty" }, variables: new Set<never>() };
const withAnotherProvider = { account: { apiProvider: "bedrock" }, variables: new Set<never>() };

type Told = Parameters<typeof signInFailure>[0];

const bodyOf = (error: object) =>
  `Failed to authenticate. API Error: 401 ${JSON.stringify({ type: "error", error })}`;

describe("whether signing in mends a failed sign-in", () => {
  const underAnthropic: ReadonlyArray<readonly [string, Told, boolean]> = [
    ["an HTTP 401", { fields: { api_error_status: 401 } }, true],
    ["no status", {}, true],
    ["a 401 in the words alone", { words: "Please run /login · API Error: 401" }, true],
    ["a 401 whose body says so", { words: bodyOf({ type: "authentication_error" }) }, true],
    [
      "a revoked token, also as an HTTP 403",
      { fields: { api_error: "token_revoked", api_error_status: 403 } },
      true,
    ],
    [
      "a disabled key, also as an HTTP 403",
      { fields: { api_error: "api_key_auth_disabled", api_error_status: 403 } },
      true,
    ],
    ["an HTTP 403", { fields: { api_error_status: 403 } }, false],
    ["an HTTP 502", { fields: { api_error_status: 502 } }, false],
    ["a 403 in the words alone", { words: "API Error: 403 Forbidden" }, false],
    ["a 407 in brackets in the words alone", { words: "Refused (HTTP 407)." }, false],
    ["a 530 that begins the words", { words: "530 The site is frozen" }, false],
    [
      "a 401 of a server's own error type",
      { fields: { api_error_status: 401, api_error_type: "overloaded_error" } },
      false,
    ],
    [
      "a 401 of a server's own error code",
      { fields: { api_error_status: 401, api_error_code: "gateway_timeout" } },
      false,
    ],
    ["a 401 whose body names an overload", { words: bodyOf({ type: "overloaded_error" }) }, false],
    [
      "a 401 whose body names a server's error by its code, and no type",
      { words: bodyOf({ code: "upstream_error", type: null }) },
      false,
    ],
    [
      "a 401 with a web page for a body",
      { fields: { api_error_status: 401 }, words: "<!DOCTYPE html><html><body>…" },
      false,
    ],
    [
      "a 401 of a service that is not available",
      { fields: { api_error_status: 401 }, words: "Service is temporarily unavailable" },
      false,
    ],
    [
      "a 401 whose body names a server's error before more braces",
      { words: `${bodyOf({ type: "overloaded_error", message: 'a "}" in it' })} {request 7}` },
      false,
    ],
    [
      "a 401 whose own error comes before another body that names a server's",
      { words: `${bodyOf({ type: "authentication_error" })} {"type":"overloaded_error"}` },
      true,
    ],
    [
      "a 401 whose body names a server's error between blanks",
      { words: bodyOf({ type: " Overloaded_Error " }) },
      false,
    ],
    [
      "a 401 whose body names a server's error by its type, and a blank code",
      { words: bodyOf({ code: " ", type: "overloaded_error" }) },
      false,
    ],
    [
      "a 401 of a server's own error type between blanks",
      { fields: { api_error_status: 401, api_error_type: " overloaded_error " } },
      false,
    ],
    [
      "a 401 that Claude Code says was a web page",
      { words: "API Error: 401 Proxy: a web page, not an API reply (HTTP 401)" },
      false,
    ],
    [
      "a status that is none, and a 403 in the words",
      { fields: { api_error_status: 401.5 }, words: "API Error: 403 Forbidden" },
      false,
    ],
    [
      "a status below any, and a 401 in the words",
      { fields: { api_error_status: 0 }, words: "API Error: 401" },
      true,
    ],
    [
      "a status above any, and a 401 in the words",
      { fields: { api_error_status: 600 }, words: "API Error: 401" },
      true,
    ],
    ["a provider's credentials", { fields: { api_error: "provider_credentials" } }, false],
  ];
  const underAnotherProvider: ReadonlyArray<readonly [string, Told, boolean]> = [
    ["no credential at all", { fields: { api_error: "no_credential" } }, true],
    ["words that nobody is logged in", { words: "Not logged in · Please run /login" }, true],
    ["a revoked token", { fields: { api_error: "token_revoked", api_error_status: 403 } }, true],
    [
      "a status in letters beside a revoked token",
      { fields: { api_error: "token_revoked", api_error_status: "403" } },
      true,
    ],
    ["an HTTP 401", { fields: { api_error_status: 401 } }, false],
    ["no status and no word of a credential", {}, false],
    [
      "no credential in an HTTP 401",
      { fields: { api_error: "no_credential", api_error_status: 401 } },
      false,
    ],
  ];
  const groups = [
    ["with Anthropic", withAnthropic, underAnthropic],
    ["with another provider", withAnotherProvider, underAnotherProvider],
  ] as const;
  for (const [where, signIn, cases] of groups) {
    for (const [what, told, mends] of cases) {
      it(`${where}, ${what}: ${mends ? "yes" : "no"}`, () => {
        const end = endAfter(translationOn(signIn), signInFailure(told));

        assert.deepStrictEqual(
          [end.reason, end.message, end.stopReason],
          ["failed", told.words ?? "Failed to authenticate.", mends ? notSignedIn : null],
        );
      });
    }
  }

  it("goes by the result's status where the message before it gave none", () => {
    const messages = signInFailure({}).map((message) =>
      message.type === "result" ? withFields(message, { api_error_status: 403 }) : message,
    );

    assert.isNull(endAfter(translationOn(withAnthropic), messages).stopReason);
  });
});

describe("a failed sign-in that Claude Code's message and its result tell differently", () => {
  const refusal = {
    fields: { api_error_status: 403 },
    words: "API Error: 403 Organization policy denied this request",
  };
  const general = { fields: { api_error_status: 401 }, words: "Failed to authenticate." };
  const revoked = {
    fields: { api_error: "token_revoked", api_error_status: 403 },
    words: "API Error: 403 OAuth token revoked",
  };
  const cases: ReadonlyArray<readonly [string, Told, Told, string, StopReason | null]> = [
    ["a refusal stays one after a general 401", refusal, general, refusal.words, null],
    [
      "a refusal stays one, in its words, after a 401 with words of its own",
      refusal,
      { ...general, words: "API Error: 401 Unauthorized" },
      refusal.words,
      null,
    ],
    ["a general message takes the result's refusal", general, refusal, refusal.words, null],
    [
      "a message with words of its own takes the result's refusal",
      { ...general, words: "Please run /login · API Error: 401" },
      refusal,
      refusal.words,
      null,
    ],
    [
      "a general 401 takes the refusal that only the result's words tell",
      general,
      { words: refusal.words },
      refusal.words,
      null,
    ],
    [
      "a general refusal takes the result's words",
      { fields: { api_error_status: 403 }, words: "authentication_failed" },
      { ...general, words: "API Error: 401 Organization policy" },
      "API Error: 401 Organization policy",
      null,
    ],
    [
      "a revoked token stays one after a refusal, in its words",
      revoked,
      refusal,
      revoked.words,
      notSignedIn,
    ],
    [
      "a 401 keeps its words beside a general result",
      { ...general, words: "API Error: 401 OAuth token has expired" },
      general,
      "API Error: 401 OAuth token has expired",
      notSignedIn,
    ],
    [
      "a 401 keeps its words beside an empty result",
      general,
      { ...general, words: "" },
      general.words,
      notSignedIn,
    ],
  ];
  for (const [what, before, atTheEnd, words, stopReason] of cases) {
    it(what, () => {
      const messages = signInFailure(before).filter((message) => message.type !== "result");
      const result = signInFailure(atTheEnd).filter((message) => message.type === "result");

      const end = endAfter(translationOn(withAnthropic), [...messages, ...result]);

      assert.deepStrictEqual([end.message, end.stopReason], [words, stopReason]);
    });
  }
});

const isWithAnthropicItself = (
  account: SignIn["account"],
  variables: ReadonlyArray<SignInVariable>,
  keySource?: unknown,
) => {
  const refused = signInFailure({ fields: { api_error_status: 401 } }, { apiKeySource: keySource });
  const signIn = { account, variables: new Set(variables) };
  return endAfter(translationOn(signIn), refused).stopReason !== null;
};

describe("whether a sign-in is with Anthropic itself", () => {
  const cases: ReadonlyArray<readonly [string, Parameters<typeof isWithAnthropicItself>, boolean]> =
    [
      ["nothing reported and nothing set", [undefined, []], true],
      [
        "a sign-in on claude.ai",
        [{ apiProvider: "firstParty", tokenSource: "claude.ai" }, []],
        true,
      ],
      ["another provider reported", [{ apiProvider: "gateway" }, []], false],
      ["another provider switched on", [undefined, ["CLAUDE_CODE_USE_VERTEX"]], false],
      [
        "another provider switched on, and Anthropic reported",
        [{ apiProvider: "firstParty" }, ["CLAUDE_CODE_USE_VERTEX"]],
        true,
      ],
      [
        "a base URL set, and Anthropic reported",
        [{ apiProvider: "firstParty", tokenSource: "claude.ai" }, ["ANTHROPIC_BASE_URL"], "none"],
        false,
      ],
      ["a token of the environment reported", [{ tokenSource: "ANTHROPIC_AUTH_TOKEN" }, []], false],
      ["a long-lived token reported", [{ tokenSource: "CLAUDE_CODE_OAUTH_TOKEN" }, []], false],
      ["a token set", [undefined, ["ANTHROPIC_AUTH_TOKEN"]], false],
      ["a long-lived token set", [undefined, ["CLAUDE_CODE_OAUTH_TOKEN"]], false],
      [
        "a token set, and another source reported",
        [{ tokenSource: "claude.ai" }, ["ANTHROPIC_AUTH_TOKEN"]],
        true,
      ],
      ["a key reported in the start-up answer", [{ apiKeySource: "ANTHROPIC_API_KEY" }, []], false],
      ["a key's helper reported", [{ apiKeySource: "apiKeyHelper" }, []], false],
      ["a key reported as the turn starts", [undefined, [], "ANTHROPIC_API_KEY"], false],
      ["a key set", [undefined, ["ANTHROPIC_API_KEY"]], false],
      ["a key set that Claude Code does not use", [undefined, ["ANTHROPIC_API_KEY"], "none"], true],
      [
        "no key reported in the start-up answer, and a helper as the turn starts",
        [{ apiKeySource: "none" }, [], "apiKeyHelper"],
        true,
      ],
      [
        "a key's helper reported in the start-up answer, and none as the turn starts",
        [{ apiKeySource: "apiKeyHelper" }, [], "none"],
        false,
      ],
      [
        "a key's source left empty in the start-up answer, and a key as the turn starts",
        [{ apiKeySource: "" }, [], "ANTHROPIC_API_KEY"],
        false,
      ],
      [
        "a key set, and an empty source as the turn starts",
        [undefined, ["ANTHROPIC_API_KEY"], ""],
        false,
      ],
      [
        "a key set, and a source that is no text",
        [undefined, ["ANTHROPIC_API_KEY"], { from: "none" }],
        false,
      ],
    ];
  for (const [what, reported, expected] of cases) {
    it(`${what}: ${expected ? "yes" : "no"}`, () => {
      assert.strictEqual(isWithAnthropicItself(...reported), expected);
    });
  }
});
