import { Schema } from "effect";

export const ReportedAccount = Schema.Struct({
  apiProvider: Schema.optionalKey(Schema.String),
  tokenSource: Schema.optionalKey(Schema.String),
  apiKeySource: Schema.optionalKey(Schema.String),
});
type ReportedAccount = typeof ReportedAccount.Type;

// https://code.claude.com/docs/en/env-vars
const otherProviderSwitches = [
  "CLAUDE_CODE_USE_ANTHROPIC_AWS",
  "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_FOUNDRY",
  "CLAUDE_CODE_USE_MANTLE",
  "CLAUDE_CODE_USE_VERTEX",
] as const;
const baseUrl = "ANTHROPIC_BASE_URL" as const;
const apiKey = "ANTHROPIC_API_KEY";
const tokens = ["ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"] as const;
const credentials = [apiKey, ...tokens] as const;

export const SignInVariable = Schema.Literals([...otherProviderSwitches, baseUrl, ...credentials]);
export type SignInVariable = typeof SignInVariable.Type;

const switchedOff = /^\s*(?:0|false)?\s*$/iu;

const isSwitchedOn = (value: string | undefined): boolean =>
  value !== undefined && !switchedOff.test(value);

const isElsewhereThanAnthropic = (address: string): boolean => {
  const url = URL.parse(address);
  return url?.origin !== "https://api.anthropic.com" || url.pathname !== "/";
};

// Of a credential's variable it is asked only whether it holds anything, and of the base URL only
// whether it is another address than Anthropic's own; neither value goes any further (ADRs 0017
// and 0036).
export const signInVariablesIn = (
  environment: Readonly<Record<string, string | undefined>>,
): ReadonlySet<SignInVariable> => {
  const address = environment[baseUrl]?.trim() ?? "";
  return new Set<SignInVariable>([
    ...otherProviderSwitches.filter((name) => isSwitchedOn(environment[name])),
    ...(address !== "" && isElsewhereThanAnthropic(address) ? [baseUrl] : []),
    ...credentials.filter((name) => Boolean(environment[name])),
  ]);
};

export interface SignIn {
  readonly account: ReportedAccount | undefined;
  /** Where the process says at the start of a turn that its key comes from. */
  readonly keySource: string | undefined;
  /** As `signInVariablesIn` names them. */
  readonly variables: ReadonlySet<SignInVariable>;
}

// As Orca does, what Claude Code reports goes before the variables, and its start-up answer before
// what it says as a turn starts; it reports no base URL, for which only the variable speaks (#126).
export const isWithAnthropic = ({ account, keySource, variables }: SignIn): boolean => {
  const isSet = (name: SignInVariable) => variables.has(name);
  const reportedKeySource = [account?.apiKeySource, keySource].find(Boolean);
  const hasOtherProvider =
    account?.apiProvider === undefined
      ? otherProviderSwitches.some(isSet)
      : account.apiProvider !== "firstParty";
  const hasToken = tokens.some(
    account?.tokenSource === undefined ? isSet : (name) => name === account.tokenSource,
  );
  const hasKey =
    reportedKeySource === undefined
      ? isSet(apiKey)
      : reportedKeySource === apiKey || reportedKeySource === "apiKeyHelper";
  return !(hasOtherProvider || isSet(baseUrl) || hasToken || hasKey);
};

// The names the types of the Agent SDK 0.3.357 give, and of the token sources, which are bare text
// there, those that Claude Code 2.1.358 holds (#126).
const apiProviders: ReadonlySet<string> = new Set([
  "anthropicAws",
  "anthropicGoogleCloud",
  "bedrock",
  "firstParty",
  "foundry",
  "gateway",
  "mantle",
  "vertex",
]);
const tokenSources: ReadonlySet<string> = new Set([
  ...tokens,
  "CCR_OAUTH_TOKEN_FILE",
  "CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR",
  "apiKeyHelper",
  "claude.ai",
  "none",
]);
const keySources: ReadonlySet<string> = new Set([
  "/login managed key",
  apiKey,
  "apiKeyHelper",
  "none",
  "oauth",
  "org",
  "project",
  "temporary",
  "user",
]);

// Text left out would count as nothing reported, and the recording would play with another notice (#126).
const knownOrUnrecognized = (known: ReadonlySet<string>, name: string): string =>
  name === "" || known.has(name) ? name : "unrecognized";

export const keySourceForRecording = (source: string): string =>
  knownOrUnrecognized(keySources, source);

export const accountForRecording = (account: ReportedAccount): ReportedAccount => ({
  ...(account.apiProvider === undefined
    ? null
    : { apiProvider: knownOrUnrecognized(apiProviders, account.apiProvider) }),
  ...(account.tokenSource === undefined
    ? null
    : { tokenSource: knownOrUnrecognized(tokenSources, account.tokenSource) }),
  ...(account.apiKeySource === undefined
    ? null
    : { apiKeySource: keySourceForRecording(account.apiKeySource) }),
});
