/**
 * The text of an answer, drawn from its Markdown: headings, lists, tables and links. While
 * the text is still arriving, Markdown that has only half arrived is drawn as if it were
 * closed. HTML in the text passes an allow-list cleaner, and no raw HTML is inserted.
 */
import Markdown from "react-markdown";
import type { Components, Options } from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import remend from "remend";

// HTML is parsed and then cleaned by GitHub's allow-list: no script, no style, no event
// handler, no frame.
const rehypePlugins: Options["rehypePlugins"] = [rehypeRaw, [rehypeSanitize, defaultSchema]];

// A link opens outside the Window.
const components: Components = {
  a: ({ children, href }) => (
    <a href={href} target="_blank" rel="noreferrer" className="underline underline-offset-2">
      {children}
    </a>
  ),
};

export const AnswerText = ({
  text,
  arriving,
}: {
  readonly text: string;
  /** Whether more of the text is still to come. */
  readonly arriving: boolean;
}) => (
  <div className="flex flex-col gap-3 text-sm leading-6 [&_h1]:text-xl [&_h1]:font-semibold [&_h2]:text-lg [&_h2]:font-semibold [&_h3]:font-semibold [&_ol]:list-decimal [&_ol]:pl-5 [&_table]:w-fit [&_table]:border-collapse [&_td]:border [&_td]:border-border [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:border-border [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_ul]:list-disc [&_ul]:pl-5">
    <Markdown remarkPlugins={[remarkGfm]} rehypePlugins={rehypePlugins} components={components}>
      {arriving ? remend(text) : text}
    </Markdown>
  </div>
);
