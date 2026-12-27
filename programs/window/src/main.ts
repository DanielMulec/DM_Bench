/**
 * The Window's interface: the frame with the Modules of the registering list, connected to
 * the Host that the Shell's channel names.
 */
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./styles.css";

import { mountWindow } from "@dm-bench/core/frame";

import { windowModules } from "./modules.ts";

const root = document.querySelector("#root");
if (root !== null) {
  mountWindow(root, windowModules);
}
