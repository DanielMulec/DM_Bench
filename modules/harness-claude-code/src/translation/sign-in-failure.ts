import { Option, Schema } from "effect";

const mendedByASignIn = new Set(["api_key_auth_disabled", "token_revoked"]);
const noCredential = "no_credential";
const providersCredentials = "provider_credentials";

const serversOwnErrors = new Set([
  "api_error",
  "bad_gateway",
  "gateway_timeout",
  "internal_error",
  "overloaded_error",
  "rate_limit_error",
  "server_error",
  "service_unavailable",
  "timeout_error",
  "upstream_error",
]);

const serversOwnWords =
  /<(?:!doctype\s+)?html\b|\ba web page, not an API reply\b|\bservice (?:is )?(?:temporarily )?unavailable\b|\bbad gateway\b|\bgateway timeout\b|\bupstream (?:connect |request )?(?:error|timeout)\b/iu;
const statusInWords = /(?:\bAPI Error:\s*|\(HTTP\s+|^\s*(?=[45]))(?<status>[1-5]\d{2})\b/iu;
const nobodyLoggedIn = /\bnot logged in\b/iu;

const bareSignInFailures = new Set([
  "",
  "authentication_failed",
  "failed to authenticate",
  "failed to authenticate.",
]);

const TextOrNone = Schema.optional(Schema.NullOr(Schema.String));

const ApiErrorFields = Schema.Struct({
  api_error: TextOrNone,
  api_error_code: TextOrNone,
  api_error_type: TextOrNone,
  api_error_status: Schema.optional(Schema.Unknown),
});
const decodeApiError = Schema.decodeUnknownOption(ApiErrorFields);
const decodeHttpStatus = Schema.decodeUnknownOption(
  Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 599 })),
);

const Body = Schema.Struct({
  code: Schema.optional(Schema.Unknown),
  type: Schema.optional(Schema.Unknown),
  error: Schema.optional(Schema.Unknown),
});
const decodeBody = Schema.decodeUnknownOption(Schema.fromJsonString(Body));
const decodeInnerError = Schema.decodeUnknownOption(Body);

export interface ToldFailure {
  readonly fields: typeof ApiErrorFields.Type;
  readonly words: string;
}

export const toldFailure = (message: unknown, words: string): ToldFailure => ({
  fields: Option.getOrElse(decodeApiError(message), () => ({})),
  words,
});

export const tellOnlyOfAFailedSignIn = (words: string): boolean =>
  bareSignInFailures.has(words.trim().toLowerCase());

const longestBody = 16_384;
const stringOrBrace = /"(?:[^"\\]|\\.)*"|[{}]/gsu;

const firstObjectIn = (words: string): string => {
  const [, fromBrace = ""] = /(\{.*)/su.exec(words) ?? [];
  const body = fromBrace.slice(0, longestBody);
  let open = 0;
  for (const { 0: token, index } of body.matchAll(stringOrBrace)) {
    open += token === "{" ? 1 : token === "}" ? -1 : 0;
    if (open === 0) {
      return body.slice(0, index + 1);
    }
  }
  return "";
};

const errorInBody = (words: string): string | undefined => {
  const body = Option.getOrUndefined(decodeBody(firstObjectIn(words)));
  const inner = Option.getOrUndefined(decodeInnerError(body?.error));
  return [inner?.code, inner?.type, body?.code, body?.type]
    .filter((name) => typeof name === "string")
    .find((name) => name.trim() !== "");
};

const isServersOwn = ({ fields, words }: ToldFailure): boolean =>
  [fields.api_error_code, fields.api_error_type, errorInBody(words)].some((name) =>
    serversOwnErrors.has(name?.trim().toLowerCase() ?? ""),
  ) || serversOwnWords.test(words);

const statusIn = ({ fields, words }: ToldFailure): number | undefined => {
  const worded = statusInWords.exec(words)?.groups?.["status"];
  return Option.getOrElse(decodeHttpStatus(fields.api_error_status), () =>
    worded === undefined ? undefined : Number(worded),
  );
};

export const isMendedByASignIn = (
  told: ReadonlyArray<ToldFailure>,
  withAnthropic: boolean,
): boolean => {
  const errors = told.flatMap(({ fields }) => fields.api_error ?? []);
  if (errors.some((error) => mendedByASignIn.has(error))) {
    return true;
  }
  const status = told.map(statusIn).findLast((known) => known !== undefined);
  if (
    (status !== undefined && status !== 401) ||
    errors.includes(providersCredentials) ||
    told.some(isServersOwn)
  ) {
    return false;
  }
  const isSaidLocally =
    status === undefined &&
    (errors.includes(noCredential) || told.some(({ words }) => nobodyLoggedIn.test(words)));
  return withAnthropic || isSaidLocally;
};
