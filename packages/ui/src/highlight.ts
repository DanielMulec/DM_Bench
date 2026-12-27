/**
 * The colours of code, as variant A of the session view's prototype gives them: Light+ on a
 * light page and Dark+ on a dark one, each token's colour as one CSS `light-dark()` value, so
 * that the code follows the page. A language the highlighter does not know, and code it
 * cannot colour, is plain.
 */
import { codeToTokens, isSupportedLanguage } from "@pierre/highlights";
import darkPlus from "@pierre/highlights/themes/dark-plus";
import lightPlus from "@pierre/highlights/themes/light-plus";
import type { CSSProperties } from "react";

/** One piece of a line of code, with its colour. */
export interface CodeToken {
  readonly text: string;
  readonly style: CSSProperties;
}

// The colours of code, for a light and a dark page.
const themes = { light: lightPlus, dark: darkPlus };

const plainLines = (code: string): ReadonlyArray<ReadonlyArray<CodeToken>> =>
  code.split("\n").map((line) => [{ text: line, style: {} }]);

/**
 * The lines of the code, each a list of tokens with their colour; one plain token for each
 * line when the language is not known.
 */
export const codeTokens = (
  code: string,
  language: string | undefined,
): ReadonlyArray<ReadonlyArray<CodeToken>> => {
  if (language === undefined || !isSupportedLanguage(language)) {
    return plainLines(code);
  }
  let tokens: ReturnType<typeof codeToTokens>["tokens"];
  try {
    ({ tokens } = codeToTokens(code, {
      lang: language,
      themes,
      defaultColor: "light-dark()",
      tokenizeMaxLineLength: 20_000,
    }));
  } catch {
    // Code the highlighter cannot colour, or a page that may not run it, shows it plain.
    return plainLines(code);
  }
  return tokens.map((line) =>
    line.map((token) => ({
      text: token.content,
      style: {
        color: token.htmlStyle?.["color"],
        fontStyle: token.htmlStyle?.["font-style"],
        fontWeight: token.htmlStyle?.["font-weight"],
      },
    })),
  );
};

/**
 * The language of a file by its name: its extension, or the whole name for a file without
 * one, such as a Dockerfile, when the highlighter knows it; undefined otherwise.
 */
export const languageOfPath = (path: string): string | undefined => {
  const name = (path.split(/[\\/]/u).at(-1) ?? "").toLowerCase();
  const dot = name.lastIndexOf(".");
  const language = dot > 0 ? name.slice(dot + 1) : name;
  return language !== "" && isSupportedLanguage(language) ? language : undefined;
};
