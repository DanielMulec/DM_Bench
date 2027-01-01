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
];
const baseUrl = "ANTHROPIC_BASE_URL";
const apiKey = "ANTHROPIC_API_KEY";
const tokens = ["ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"];

const isSwitchedOn = (value: string | undefined): boolean =>
  !["", "0", "false"].includes((value ?? "").trim().toLowerCase());

// Of a credential's variable it is asked only whether it holds anything (ADR 0017).
export const signInVariablesIn = (
  environment: Readonly<Record<string, string | undefined>>,
): ReadonlySet<string> =>
  new Set([
    ...otherProviderSwitches.filter((name) => isSwitchedOn(environment[name])),
    ...[baseUrl, apiKey, ...tokens].filter((name) => Boolean(environment[name])),
  ]);

export interface SignIn {
  readonly account: ReportedAccount | undefined;
  /** Where the process says at the start of a turn that its key comes from. */
  readonly keySource: string | undefined;
  /** As `signInVariablesIn` names them. */
  readonly variables: ReadonlySet<string>;
}

// As Orca does, what Claude Code reports goes before the variables; it reports no base URL, for which
// only the variable speaks (#126).
export const isWithAnthropic = ({ account, keySource, variables }: SignIn): boolean => {
  const isSet = (name: string) => variables.has(name);
  const keySources = [account?.apiKeySource, keySource].filter((source) => source !== undefined);
  const hasOtherProvider =
    account?.apiProvider === undefined
      ? otherProviderSwitches.some(isSet)
      : account.apiProvider !== "firstParty";
  const hasToken =
    account?.tokenSource === undefined ? tokens.some(isSet) : tokens.includes(account.tokenSource);
  const hasKey =
    keySources.length === 0
      ? isSet(apiKey)
      : keySources.some((source) => source === apiKey || source === "apiKeyHelper");
  return !(hasOtherProvider || isSet(baseUrl) || hasToken || hasKey);
};
