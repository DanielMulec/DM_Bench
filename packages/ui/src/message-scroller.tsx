/**
 * shadcn/ui's Message Scroller for AI interfaces, on Tailwind: a scrolling list that follows
 * its end while its content grows, as long as the user is at the end. Scrolling up stops it,
 * and scrolling back to the end starts it again. It draws every row it is given.
 */
import { useEffect, useRef } from "react";
import type { ComponentProps } from "react";

import { cn } from "./class-names.ts";

// How near the end, in pixels, still counts as at the end.
const nearTheEnd = 8;

export const MessageScroller = ({
  className,
  contentClassName,
  children,
  ...props
}: ComponentProps<"section"> & { readonly contentClassName?: string }) => {
  const list = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const scroller = list.current;
    const grows = content.current;
    if (scroller === null || grows === null) {
      return undefined;
    }
    let following = true;
    // Where the list was last put at its end. Only the user moves it above that: a scroll
    // that the list's own move caused can arrive after more content did, and is no sign that
    // the user scrolled up.
    let placed = 0;
    const toTheEnd = () => {
      scroller.scrollTop = scroller.scrollHeight;
      placed = scroller.scrollTop;
    };
    const onScroll = () => {
      if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= nearTheEnd) {
        following = true;
        placed = scroller.scrollTop;
      } else if (scroller.scrollTop < placed - nearTheEnd) {
        following = false;
      }
    };
    const resized = new ResizeObserver(() => {
      if (following) {
        toTheEnd();
      }
    });
    toTheEnd();
    scroller.addEventListener("scroll", onScroll, { passive: true });
    resized.observe(grows);
    return () => {
      resized.disconnect();
      scroller.removeEventListener("scroll", onScroll);
    };
  }, []);
  return (
    <section
      ref={list}
      data-slot="message-scroller"
      className={cn("min-h-0 overflow-y-auto", className)}
      {...props}
    >
      <div ref={content} data-slot="message-scroller-content" className={contentClassName}>
        {children}
      </div>
    </section>
  );
};
