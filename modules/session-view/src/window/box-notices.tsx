export const BoxNotices = ({ notices }: { readonly notices: ReadonlyArray<string> }) =>
  [...new Set(notices)].map((notice) => (
    <p key={notice} role="status" className="px-3 text-[13px] text-pretty text-muted-foreground">
      {notice}
    </p>
  ));
