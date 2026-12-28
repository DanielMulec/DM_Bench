import { hostHttpOrigin } from "@dm-bench/core/shapes";

/**
 * The content security policy of the interface: nothing loads, connects or frames but its own
 * bundle, the images in the page's own memory, and its Host. `'wasm-unsafe-eval'` lets the code
 * highlighter's WebAssembly compile, and allows no `eval` of script.
 */
export const contentSecurityPolicy = (hostUrl: string): string => {
  const host = new URL(hostUrl);
  return [
    "default-src 'none'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src ${host.protocol}//${host.host} ${hostHttpOrigin(hostUrl)}`,
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
};
