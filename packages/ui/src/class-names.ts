import { clsx } from "clsx";
import type { ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/**
 * Joins Tailwind class names, the later winning where two set the same thing.
 */
export const cn = (...inputs: ReadonlyArray<ClassValue>): string => twMerge(clsx(inputs));

/** A Base UI part's props with its class name as a plain string, as Tailwind gives it. */
export type Styled<P> = Omit<P, "className"> & { readonly className?: string };
