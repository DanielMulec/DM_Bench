import { CSPProvider } from "@base-ui/react/csp-provider";
import type { ReactNode } from "react";

/**
 * Keeps the parts of this library inside it from rendering a `<style>` element of their own,
 * so that a page whose content security policy allows only its own stylesheets refuses none.
 * The page's stylesheet holds those rules instead.
 */
export const OwnStylesheetsOnly = ({ children }: { readonly children: ReactNode }) => (
  <CSPProvider disableStyleElements>{children}</CSPProvider>
);
