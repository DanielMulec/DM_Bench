import { CSPProvider } from "@base-ui/react/csp-provider";
import type { ReactNode } from "react";

/**
 * Keeps the parts of this library inside it from rendering a `<style>` element of their own,
 * which a content security policy that allows only the page's own stylesheets refuses.
 */
export const NoStyleElements = ({ children }: { readonly children: ReactNode }) => (
  <CSPProvider disableStyleElements>{children}</CSPProvider>
);
