import { text as uiText } from "@dm-bench/core/texts";
import { cn } from "@dm-bench/ui/class-names";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockLine,
} from "@dm-bench/ui/code-block";
import { codeTokens } from "@dm-bench/ui/highlight";
import { memo } from "react";
import Markdown from "react-markdown";
import type { Components, ExtraProps, Options } from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remend from "remend";
import { unified } from "unified";

const githubStyleSanitizerSchema = defaultSchema;
const rehypePlugins: Options["rehypePlugins"] = [
  rehypeRaw,
  [rehypeSanitize, githubStyleSanitizerSchema],
];
const remarkPlugins: Options["remarkPlugins"] = [remarkGfm, remarkBreaks];

type Element = NonNullable<ExtraProps["node"]>;
type ElementContent = Element["children"][number];

const textOf = (nodes: ReadonlyArray<ElementContent>): string =>
  nodes
    .map((node) => {
      if (node.type === "text") {
        return node.value;
      }
      return node.type === "element" ? textOf(node.children) : "";
    })
    .join("");

const languageOfCodeElement = (code: Element): string | undefined => {
  const classes = code.properties["className"];
  const names = Array.isArray(classes) ? classes.map(String) : [];
  return names.find((name) => name.startsWith("language-"))?.slice("language-".length);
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
        {codeTokens(code.endsWith("\n") ? code.slice(0, -1) : code, language).map((line, index) => (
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
  a: ({ children, href }) => (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  ),
  table: ({ children }) => (
    <div className="typeset-scroll">
      <table>{children}</table>
    </div>
  ),
  pre: ({ children, node }) => {
    const code = node?.children.find(
      (child): child is Element => child.type === "element" && child.tagName === "code",
    );
    return code === undefined ? (
      <pre>{children}</pre>
    ) : (
      <FencedCode code={textOf(code.children)} language={languageOfCodeElement(code)} />
    );
  },
};

const parser = unified().use(remarkParse).use(remarkGfm);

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

const MarkdownBlock = memo(function MarkdownBlock({ markdown }: { readonly markdown: string }) {
  return (
    <Markdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={components}>
      {markdown}
    </Markdown>
  );
});

/**
 * The text of an answer, drawn from its Markdown. HTML in the text passes an allow-list
 * cleaner, and no raw HTML is inserted. While the text is `arriving`, Markdown that has only
 * half arrived is drawn as if it were closed. Each block is drawn again only when its own
 * Markdown changes; that is not only the block still arriving, since a link definition that
 * arrives changes the Markdown of every block, and a text with footnotes is one block.
 */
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
        <MarkdownBlock key={index} markdown={markdown} />
      ))}
    </div>
  );
};
