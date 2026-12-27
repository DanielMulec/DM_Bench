/**
 * The text of an answer, drawn from its Markdown in the typeset of variant A of the session
 * view's prototype: headings, lists, quotes, tables, links, code in a chip, and blocks of code
 * coloured by their language, each with a copy button. A single line break stays a line
 * break, as the Harness's own terminal shows it. While the text is still arriving, Markdown
 * that has only half arrived is drawn as if it were closed, and only the block still arriving
 * is drawn again when more text arrives. HTML in the text passes an allow-list cleaner, and no
 * raw HTML is inserted.
 */
import { text as uiText } from "@dm-bench/core/texts";
import { cn } from "@dm-bench/ui/class-names";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockLine,
} from "@dm-bench/ui/code-block";
import { codeToTokens, isSupportedLanguage } from "@pierre/highlights";
import darkPlus from "@pierre/highlights/themes/dark-plus";
import lightPlus from "@pierre/highlights/themes/light-plus";
import { memo } from "react";
import type { CSSProperties } from "react";
import Markdown from "react-markdown";
import type { Components, ExtraProps, Options } from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remend from "remend";
import { unified } from "unified";

// HTML is parsed and then cleaned by GitHub's allow-list: no script, no style, no event
// handler, no frame.
const rehypePlugins: Options["rehypePlugins"] = [rehypeRaw, [rehypeSanitize, defaultSchema]];
const remarkPlugins: Options["remarkPlugins"] = [remarkGfm, remarkBreaks];

type Element = NonNullable<ExtraProps["node"]>;
type ElementContent = Element["children"][number];

// The colours of code, for a light and a dark page.
const themes = { light: lightPlus, dark: darkPlus };

const textOf = (nodes: ReadonlyArray<ElementContent>): string =>
  nodes
    .map((node) => {
      if (node.type === "text") {
        return node.value;
      }
      return node.type === "element" ? textOf(node.children) : "";
    })
    .join("");

// The language a fenced block of code names, as `language-…` on its code element.
const languageOf = (code: Element): string | undefined => {
  const classes = code.properties["className"];
  const names = Array.isArray(classes) ? classes.map(String) : [];
  return names.find((name) => name.startsWith("language-"))?.slice("language-".length);
};

interface Token {
  readonly text: string;
  readonly style: CSSProperties;
}

const plainLines = (code: string): ReadonlyArray<ReadonlyArray<Token>> =>
  code.split("\n").map((line) => [{ text: line, style: {} }]);

// The lines of the code, each a list of tokens with their colour; one plain token for each
// line when the language is not known.
const tokensOf = (
  code: string,
  language: string | undefined,
): ReadonlyArray<ReadonlyArray<Token>> => {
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

const FencedCode = ({
  code,
  language,
}: {
  readonly code: string;
  readonly language: string | undefined;
}) => (
  <CodeBlock data-language={language}>
    <CodeBlockActions>
      <CodeBlockCopyButton
        value={code}
        label={uiText("session.copy")}
        copiedLabel={uiText("session.copied")}
      />
    </CodeBlockActions>
    <CodeBlockContent>
      <code>
        {tokensOf(code.endsWith("\n") ? code.slice(0, -1) : code, language).map((line, index) => (
          // Lines have no identity beyond their place.
          <CodeBlockLine key={index}>
            {line.map((token, at) => (
              <span key={at} style={token.style}>
                {token.text}
              </span>
            ))}
          </CodeBlockLine>
        ))}
      </code>
    </CodeBlockContent>
  </CodeBlock>
);

const components: Components = {
  // A link opens outside the Window.
  a: ({ children, href }) => (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  ),
  // A wide table scrolls on its own, and the text beside it stays in the column.
  table: ({ children }) => (
    <div className="typeset-scroll">
      <table>{children}</table>
    </div>
  ),
  // A fenced block of code, coloured by the language it names.
  pre: ({ children, node }) => {
    const code = node?.children.find(
      (child): child is Element => child.type === "element" && child.tagName === "code",
    );
    return code === undefined ? (
      <pre>{children}</pre>
    ) : (
      <FencedCode code={textOf(code.children)} language={languageOf(code)} />
    );
  },
};

const parser = unified().use(remarkParse).use(remarkGfm);

/**
 * The Markdown of each block of the text, in order, to be drawn on its own: a finished block
 * keeps the same Markdown while more arrives after it. The last block, while more is still to
 * come, is drawn as if its half-arrived Markdown were closed. A link's target defined in
 * another block comes with every block; footnotes need the whole text, so a text that has
 * them is one block.
 */
const blocksOf = (text: string, arriving: boolean): ReadonlyArray<string> => {
  const children = parser.parse(text).children;
  if (children.some((block) => block.type === "footnoteDefinition")) {
    return [arriving ? remend(text) : text];
  }
  const sources = children.map((block, index) => ({
    type: block.type,
    markdown: text
      .slice(block.position?.start.offset ?? 0, children[index + 1]?.position?.start.offset)
      .trimEnd(),
  }));
  const definitions = sources
    .filter((block) => block.type === "definition")
    .map((block) => block.markdown)
    .join("\n");
  const drawn = sources.filter((block) => block.type !== "definition");
  return drawn.map(({ markdown }, index) => {
    const closed = arriving && index === drawn.length - 1 ? remend(markdown) : markdown;
    return definitions.length === 0 ? closed : `${closed}\n\n${definitions}`;
  });
};

// One block, drawn again only when its own Markdown changes.
const Block = memo(function Block({ markdown }: { readonly markdown: string }) {
  return (
    <Markdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={components}>
      {markdown}
    </Markdown>
  );
});

export const AnswerText = ({
  text,
  arriving,
  dense = false,
  className,
}: {
  readonly text: string;
  /** Whether more of the text is still to come. */
  readonly arriving: boolean;
  /** Whether it is drawn a size smaller, as text inside the work of a Turn is. */
  readonly dense?: boolean;
  readonly className?: string | undefined;
}) => {
  const blocks = blocksOf(text, arriving);
  return (
    <div
      className={cn(
        "typeset min-w-0 wrap-break-word",
        dense ? "typeset-dense" : "typeset-answer",
        className,
      )}
    >
      {blocks.map((markdown, index) => (
        // A block is the block at its place in the text.
        <Block key={index} markdown={markdown} />
      ))}
    </div>
  );
};
