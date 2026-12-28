import { hostHttpOrigin } from "@dm-bench/core/shapes";

/**
 * The content security policy of the interface: its own bundled scripts, styles, images and
 * fonts, the images it holds in the page's own memory, and its Host: the connection, and the
 * HTTP requests beside it on the same port. Nothing else loads, connects or frames. Its scripts
 * may compile WebAssembly, which the highlighter that colours code in an answer is written in;
 * that allows no `eval` of script.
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
