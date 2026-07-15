import type { Metadata } from "next";
import { Toaster } from "sonner";
import "@excalidraw/excalidraw/index.css";
import "./globals.css";

export const metadata: Metadata = { title: "Onsite | Interview rehearsal", description: "A grounded interview simulator for your next role." };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) { return <html lang="en"><body><Toaster richColors position="top-right" />{children}</body></html>; }
