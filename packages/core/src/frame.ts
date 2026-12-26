/**
 * The frame of the interface: the React components that every Module stands on, with the
 * Slots a Module fills and the one function that holds every text.
 */
export { mountWindow } from "./frame/window.tsx";
export type { MainViewProps, WindowModule } from "./frame/slots.ts";
export { text } from "./texts.ts";
export type { TextKey } from "./texts.ts";
