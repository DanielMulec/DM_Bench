import { clsx } from "clsx";
import type { ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/**
 * Joins Tailwind class names; where two conflict, the later wins, as tailwind-merge resolves
 * them
 * (https://github.com/dcastil/tailwind-merge/blob/tailwind-merge@3.7.3/packages/tailwind-merge/docs/what-is-it-for.md).
 */
export const cn = (...inputs: ReadonlyArray<ClassValue>): string => twMerge(clsx(inputs));

/** A Base UI part's props with its class name as a plain string, as Tailwind gives it. */
export type Styled<P> = Omit<P, "className"> & { readonly className?: string };
