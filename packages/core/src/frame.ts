/**
 * The frame of the interface: the React components that every Module stands on, with the
 * Slots a Module fills. Their texts come from `@dm-bench/core/texts`.
 */
export { mountWindow } from "./frame/window.tsx";
export type { MainViewProps, WindowModule, WindowServices } from "./frame/slots.ts";
