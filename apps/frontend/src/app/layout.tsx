import type { Metadata } from "next";
import { Inter } from "next/font/google";
import { Toaster } from "sonner";
import "@excalidraw/excalidraw/index.css";
import "./globals.css";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-sans",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Onsite | Your full technical onsite, simulated",
  description:
    "Paste a resume and a job description, then run a live three round interview: behavioral, live coding, and system design, ending in a scored readiness report.",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={inter.variable}>
      <body>
        <Toaster richColors position="top-right" />
        {children}
      </body>
    </html>
  );
}
