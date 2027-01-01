import { hostHttpOrigin } from "@dm-bench/core/shapes";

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
