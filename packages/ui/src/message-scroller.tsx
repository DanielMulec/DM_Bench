import { useEffect, useRef, useState } from "react";
import type { ComponentProps } from "react";

import { cn } from "./class-names.ts";
import { ArrowDownIcon } from "./icons.ts";

const atTheEndWithinPx = 8;
const jumpButtonShownBeyondPx = 240;

type ScrollerProps = ComponentProps<"section"> & {
  readonly contentClassName?: string;
  /** The words of the button that leads back to the end. */
  readonly jumpLabel: string;
  /** Changing it puts the list at its end and follows the end from there. */
  readonly followKey?: unknown;
};

/**
 * shadcn/ui's Message Scroller for AI interfaces, as variant A of the session view's prototype
 * has it: a scrolling list that follows its end while its content grows or the list itself
 * shrinks, as long as the user is at the end. Scrolling up stops it, and scrolling back to the
 * end starts it again. Well away from the end, a floating button with the words it is given
 * leads back, and hands the focus to the list. Whoever holds the list makes it follow its end
 * again by changing `followKey`, as after the user sent a message. It draws every row it is
 * given.
 */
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
  const followTheEnd = useRef<() => void>(() => {});
  const [away, setAway] = useState(false);
  const focusTheListBeforeTheButtonHides = () => list.current?.focus({ preventScroll: true });
  // oxlint-disable-next-line dm-bench/no-use-effect -- follows the list's scroll and size in the DOM
  useEffect(() => {
    const scroller = list.current;
    const grows = content.current;
    if (scroller === null || grows === null) {
      return undefined;
    }
    let following = true;
    // A scroll event of the list's own move can arrive after more content did (#39).
    let placedAtTheEnd = 0;
    const toTheEnd = () => {
      scroller.scrollTop = scroller.scrollHeight;
      placedAtTheEnd = scroller.scrollTop;
    };
    const fromTheEnd = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    const onScroll = () => {
      if (fromTheEnd() <= atTheEndWithinPx) {
        following = true;
        placedAtTheEnd = scroller.scrollTop;
      } else if (scroller.scrollTop < placedAtTheEnd - atTheEndWithinPx) {
        following = false;
      }
      setAway(!following && fromTheEnd() > jumpButtonShownBeyondPx);
    };
    followTheEnd.current = () => {
      following = true;
      setAway(false);
      toTheEnd();
    };
    const resized = new ResizeObserver(() => {
      if (following) {
        toTheEnd();
      } else {
        setAway(fromTheEnd() > jumpButtonShownBeyondPx);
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
    followTheEnd.current();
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
          focusTheListBeforeTheButtonHides();
          followTheEnd.current();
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
