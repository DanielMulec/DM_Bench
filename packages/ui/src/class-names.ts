/**
 * Joins Tailwind class names, the later winning where two set the same thing.
 */
import { clsx } from "clsx";
import type { ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export const cn = (...inputs: ReadonlyArray<ClassValue>): string => twMerge(clsx(inputs));
