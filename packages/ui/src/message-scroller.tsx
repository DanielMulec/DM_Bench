/**
 * shadcn/ui's Message Scroller for AI interfaces, as variant A of the session view's prototype
 * has it: a scrolling list that follows its end while its content grows or the list itself
 * shrinks, as long as the user is at the end. Scrolling up stops it, and scrolling back to the
 * end starts it again. Well away from the end, a floating button with the words it is given
 * leads back, and hands the focus to the list. Whoever holds the list makes it follow its end
 * again by changing `followKey`, as after the user sent a message. It draws every row it is
 * given.
 */
import { useEffect, useRef, useState } from "react";
import type { ComponentProps } from "react";

import { cn } from "./class-names.ts";
import { ArrowDownIcon } from "./icons.ts";

// How near the end, in pixels, still counts as at the end.
const nearTheEnd = 8;
// How far from the end, in pixels, the button that leads back shows.
const awayFromTheEnd = 240;

type ScrollerProps = ComponentProps<"section"> & {
  readonly contentClassName?: string;
  /** The words of the button that leads back to the end. */
  readonly jumpLabel: string;
  /** Changing it puts the list at its end and follows the end from there. */
  readonly followKey?: unknown;
};

export const MessageScroller = ({
  className,
  contentClassName,
  children,
  jumpLabel,
  followKey,
  ...props
}: ScrollerProps) => {
  const list = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  // Puts the list at its end and follows it; set once the list is there.
  const follow = useRef<() => void>(() => {});
  const [away, setAway] = useState(false);
  // oxlint-disable-next-line dm-bench/no-use-effect -- follows the list's scroll and size in the DOM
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
    const fromTheEnd = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    const onScroll = () => {
      if (fromTheEnd() <= nearTheEnd) {
        following = true;
        placed = scroller.scrollTop;
      } else if (scroller.scrollTop < placed - nearTheEnd) {
        following = false;
      }
      setAway(!following && fromTheEnd() > awayFromTheEnd);
    };
    follow.current = () => {
      following = true;
      setAway(false);
      toTheEnd();
    };
    // Content that grows while the user reads above it can take the end out of reach.
    const resized = new ResizeObserver(() => {
      if (following) {
        toTheEnd();
      } else {
        setAway(fromTheEnd() > awayFromTheEnd);
      }
    });
    toTheEnd();
    scroller.addEventListener("scroll", onScroll, { passive: true });
    resized.observe(grows);
    resized.observe(scroller);
    return () => {
      resized.disconnect();
      scroller.removeEventListener("scroll", onScroll);
    };
  }, []);
  // oxlint-disable-next-line dm-bench/no-use-effect -- puts the list in the DOM at its end when followKey changes
  useEffect(() => {
    follow.current();
  }, [followKey]);
  return (
    <div data-slot="message-scroller-frame" className={cn("relative min-h-0", className)}>
      <section
        ref={list}
        data-slot="message-scroller"
        tabIndex={-1}
        className="h-full overflow-x-hidden overflow-y-auto overscroll-contain outline-none [overflow-anchor:none]"
        {...props}
      >
        <div ref={content} data-slot="message-scroller-content" className={contentClassName}>
          {children}
        </div>
      </section>
      <button
        type="button"
        data-slot="message-scroller-jump"
        tabIndex={away ? 0 : -1}
        aria-hidden={!away}
        onClick={() => {
          // The button hides itself: the focus goes on to the list it led back in.
          list.current?.focus({ preventScroll: true });
          follow.current();
        }}
        className={cn(
          "absolute bottom-3 left-1/2 flex h-8 -translate-x-1/2 items-center gap-1.5 rounded-full border bg-popover px-3.5 text-xs font-medium text-popover-foreground shadow-lg transition-[opacity,translate] duration-150 outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50",
          !away && "pointer-events-none translate-y-2 opacity-0",
        )}
      >
        <ArrowDownIcon className="size-3.5" />
        {jumpLabel}
      </button>
    </div>
  );
};
