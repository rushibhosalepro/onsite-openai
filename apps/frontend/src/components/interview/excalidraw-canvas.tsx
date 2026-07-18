"use client";

import { Excalidraw } from "@excalidraw/excalidraw";
import type { ComponentProps } from "react";

/**
 * Keep Excalidraw's browser-only module behind a client component boundary.
 * Next dynamically loads this wrapper only when the Canvas tab is opened.
 */
export default function ExcalidrawCanvas(
  props: ComponentProps<typeof Excalidraw>,
) {
  return <Excalidraw {...props} />;
}
