import { Component, Fragment } from "react";
import type { ErrorInfo, ReactNode } from "react";

import { Button } from "./button.tsx";
import { cn } from "./class-names.ts";
import { TriangleAlertIcon } from "./icons.ts";

/**
 * The name on the page's global object under which a journey of the Window lists the surfaces
 * that throw while they draw, before the page's own script runs, as it puts its stand-in for
 * the Shell's channel there. The Shell puts nothing there, so no user of DM Bench can make a
 * surface throw (#70).
 */
export const surfacesThrowingName = "dmBenchSurfacesThrowing";

const throwsOnPurpose = (surface: string): boolean => {
  const listed: unknown = Object.getOwnPropertyDescriptor(globalThis, surfacesThrowingName)?.value;
  return Array.isArray(listed) && listed.includes(surface);
};

const ThrowsWhenListed = ({ surface }: { readonly surface: string }) => {
  if (throwsOnPurpose(surface)) {
    throw new Error(`The ${surface} throws on purpose, as a journey asked.`);
  }
  return null;
};

/** What the soft message of a surface says, and what its controls do. */
interface FaultWords {
  /** What went wrong, in the surface's words. */
  readonly message: string;
  /** What still works. */
  readonly detail: string;
  readonly retry: string;
  /** The control that closes the surface, where it can be closed. */
  readonly close?: { readonly label: string; readonly onClose: () => void };
}

interface ErrorBoundaryProps extends FaultWords {
  /** The surface's name, which the log names and a journey lists to make it throw. */
  readonly surface: string;
  /** The classes of the soft message's place, so that it fills the surface's place. */
  readonly className?: string;
  readonly children: ReactNode;
}

interface Caught {
  readonly fault: unknown;
  /** How many times the user asked to draw the surface again, which draws it anew. */
  readonly tries: number;
}

const SoftMessage = ({
  className,
  close,
  detail,
  message,
  onRetry,
  retry,
}: FaultWords & { readonly className?: string | undefined; readonly onRetry: () => void }) => (
  <div
    role="alert"
    data-slot="fault"
    className={cn(
      "flex flex-col items-center justify-center gap-3 p-6 text-center text-sm",
      className,
    )}
  >
    <span className="flex size-9 items-center justify-center rounded-xl bg-muted text-muted-foreground">
      <TriangleAlertIcon aria-hidden className="size-4" />
    </span>
    <div className="flex max-w-xs flex-col gap-1">
      <p className="font-medium text-pretty">{message}</p>
      <p className="text-[13px] text-pretty text-muted-foreground">{detail}</p>
    </div>
    <div className="flex items-center gap-2">
      <Button variant="outline" size="sm" onClick={onRetry}>
        {retry}
      </Button>
      {close === undefined ? null : (
        <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={close.onClose}>
          {close.label}
        </Button>
      )}
    </div>
  </div>
);

/**
 * A runtime fault boundary around one surface of the interface (ADR 0031): what a part inside
 * it throws while it draws is logged and shows a soft message in the surface's place, with a
 * control that draws the surface again, and one that closes it where it can be closed. The
 * rest of the interface keeps working.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, Caught> {
  override state: Caught = { fault: undefined, tries: 0 };

  static getDerivedStateFromError(fault: unknown): Partial<Caught> {
    return { fault: fault ?? new Error("A surface threw nothing.") };
  }

  override componentDidCatch(fault: unknown, info: ErrorInfo): void {
    console.error(`The ${this.props.surface} could not be drawn.`, fault, info.componentStack);
  }

  override render(): ReactNode {
    const { children, className, surface, ...words } = this.props;
    if (this.state.fault !== undefined) {
      return (
        <SoftMessage
          {...words}
          className={className}
          onRetry={() => this.setState((caught) => ({ fault: undefined, tries: caught.tries + 1 }))}
        />
      );
    }
    return (
      <Fragment key={this.state.tries}>
        <ThrowsWhenListed surface={surface} />
        {children}
      </Fragment>
    );
  }
}
