/** The frame of the interface that every Module stands on, with the Slots a Module fills (ADR 0031). */
export { mountWindow } from "./frame/window.tsx";
export type { MainViewProps, WindowModule, WindowServices } from "./frame/slots.ts";
