import type { CanUseTool, PermissionResult } from "@anthropic-ai/claude-agent-sdk";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { AgentSdk } from "../host.ts";

const notesIn = (folder: string) => join(folder, "answers-to-claude-code.jsonl");

export const answersToClaudeCode = (folder: string): ReadonlyArray<PermissionResult["behavior"]> =>
  existsSync(notesIn(folder))
    ? readFileSync(notesIn(folder), "utf8")
        .split("\n")
        .flatMap((line) => (line === "allow" || line === "deny" ? [line] : []))
    : [];

export const notingAnswers = (sdk: AgentSdk, folder: string) => {
  const givenUp = new AbortController();
  const noting: AgentSdk = {
    ...sdk,
    query: (params) => {
      const { canUseTool } = params.options;
      if (canUseTool === undefined) {
        return sdk.query(params);
      }
      const noted: CanUseTool = async (tool, input, asked) => {
        const signal = AbortSignal.any([asked.signal, givenUp.signal]);
        const answer = await canUseTool(tool, input, { ...asked, signal });
        appendFileSync(notesIn(folder), `${answer?.behavior ?? "none"}\n`);
        return answer;
      };
      return sdk.query({ ...params, options: { ...params.options, canUseTool: noted } });
    },
  };
  return { sdk: noting, giveUpItsAsks: () => givenUp.abort() };
};
