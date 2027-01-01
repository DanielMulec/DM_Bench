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
  /<(?:!doctype\s+)?html\b|\bservice (?:is )?(?:temporarily )?unavailable\b|\bbad gateway\b|\bgateway timeout\b|\bupstream (?:connect |request )?(?:error|timeout)\b/iu;
const statusInWords = /(?:\bAPI Error:\s*|\(HTTP\s+|^\s*(?=[45]))(?<status>[1-5]\d{2})\b/iu;
const nobodyLoggedIn = /\bnot logged in\b/iu;

const TextOrNone = Schema.optional(Schema.NullOr(Schema.String));

const ApiErrorFields = Schema.Struct({
  api_error: TextOrNone,
  api_error_code: TextOrNone,
  api_error_type: TextOrNone,
  api_error_status: Schema.optional(Schema.NullOr(Schema.Finite)),
});
const decodeApiError = Schema.decodeUnknownOption(ApiErrorFields);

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

const errorInBody = (words: string): string | undefined => {
  const json = words.slice(words.indexOf("{"), words.lastIndexOf("}") + 1);
  const body = Option.getOrUndefined(decodeBody(json));
  const inner = Option.getOrUndefined(decodeInnerError(body?.error));
  return [inner?.code, inner?.type, body?.code, body?.type].find(
    (name) => typeof name === "string",
  );
};

const isServersOwn = ({ fields, words }: ToldFailure): boolean =>
  [fields.api_error_code, fields.api_error_type, errorInBody(words)].some((name) =>
    serversOwnErrors.has(name?.toLowerCase() ?? ""),
  ) || serversOwnWords.test(words);

const statusOf = (told: ReadonlyArray<ToldFailure>): number | undefined => {
  const typed = told.flatMap(({ fields }) => fields.api_error_status ?? []);
  const worded = told.flatMap(({ words }) => statusInWords.exec(words)?.groups?.["status"] ?? []);
  return typed.at(-1) ?? worded.map(Number).at(-1);
};

export const isMendedByASignIn = (
  told: ReadonlyArray<ToldFailure>,
  withAnthropic: boolean,
): boolean => {
  const errors = told.flatMap(({ fields }) => fields.api_error ?? []);
  if (errors.some((error) => mendedByASignIn.has(error))) {
    return true;
  }
  const status = statusOf(told);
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
