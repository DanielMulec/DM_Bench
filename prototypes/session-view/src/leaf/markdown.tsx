import { createElement, memo, type ComponentProps, type ReactElement } from "react"
import { Streamdown } from "streamdown"

import { CodeBlock, CodeBlockActions, CodeBlockContent, CodeBlockCopyButton, CodeBlockLine } from "@/components/ui/code-block"
import { useHighlightedCode } from "@/hooks/use-highlighted-code"
import { cn } from "@/lib/utils"

type ElementProps = { node?: unknown; className?: string; children?: React.ReactNode }

/** Streamdown styles its elements itself; typeset does that here, so its class names are dropped. */
const plain = (tag: string) =>
  function PlainElement({ node: _node, className: _className, ...props }: ElementProps) {
    return createElement(tag, props)
  }

function Fence({ code, language }: { code: string; language: string }) {
  const lines = useHighlightedCode(code, language)
  return (
    <CodeBlock size="sm" className="not-typeset my-3">
      <CodeBlockActions>
        <CodeBlockCopyButton value={code} />
      </CodeBlockActions>
      <CodeBlockContent>
        {lines.map((line, index) => (
          <CodeBlockLine key={index}>{line}</CodeBlockLine>
        ))}
      </CodeBlockContent>
    </CodeBlock>
  )
}

const components = {
  ...Object.fromEntries(
    ["h1", "h2", "h3", "h4", "h5", "h6", "p", "ul", "ol", "li", "blockquote", "hr", "strong", "em", "thead", "tbody", "tr", "th", "td"].map(
      (tag) => [tag, plain(tag)]
    )
  ),
  table: ({ node: _node, className: _className, ...props }: ElementProps) => (
    <div className="max-md:overflow-x-auto">
      <table {...props} className="max-md:min-w-[34rem]" />
    </div>
  ),
  a: ({ node: _node, className: _className, ...props }: ElementProps & ComponentProps<"a">) => (
    <a {...props} target="_blank" rel="noreferrer" />
  ),
  code: ({ children }: ElementProps) => <code>{children}</code>,
  pre: ({ children }: ElementProps) => {
    const code = (children as ReactElement<ElementProps> | undefined)?.props
    return <Fence code={String(code?.children ?? "")} language={/language-(\S+)/.exec(code?.className ?? "")?.[1] ?? "text"} />
  },
} as ComponentProps<typeof Streamdown>["components"]

export const Markdown = memo(function Markdown({
  text,
  streaming,
  dense,
  className,
}: {
  text: string
  streaming?: boolean
  dense?: boolean
  className?: string
}) {
  return (
    <Streamdown
      mode={streaming ? "streaming" : "static"}
      components={components}
      controls={false}
      linkSafety={{ enabled: false }}
      className={cn("typeset min-w-0 wrap-break-word", dense ? "typeset-dense" : "typeset-answer", className)}
    >
      {text}
    </Streamdown>
  )
})
