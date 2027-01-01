import { text } from "@dm-bench/core/texts";

export const NotListed = ({ count }: { readonly count: number }) => (
  <p className="flex min-h-9 items-center justify-center border-t px-3.5 text-xs text-muted-foreground">
    {count === 1
      ? text("session.changes.oneNotListed")
      : text("session.changes.notListed", { count: String(count) })}
  </p>
);
