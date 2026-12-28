/**
 * What the user is told above the message box, or above the request card that stands in its
 * place, each once, in Variant A's words above the box: small and muted.
 */
export const BoxNotices = ({ notices }: { readonly notices: ReadonlyArray<string> }) =>
  [...new Set(notices)].map((notice) => (
    <p key={notice} role="status" className="px-3 text-[13px] text-pretty text-muted-foreground">
      {notice}
    </p>
  ));
