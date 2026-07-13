import type { Metadata } from "next";
import { Instrument_Serif, JetBrains_Mono } from "next/font/google";
import "./globals.css";

const instrumentSerif = Instrument_Serif({
  weight: ["400"],
  style: ["normal", "italic"],
  variable: "--font-serif",
  subsets: ["latin"],
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  weight: ["400", "500"],
  variable: "--font-mono",
  subsets: ["latin"],
  display: "swap",
});

export const metadata: Metadata = {
  title: "NüHealth — Biomarker Tracker",
  description: "Personal health biomarker tracker for women",
};

import TopNav from "@/components/ui/TopNav";
import ScrollbarActivity from "@/components/ui/ScrollbarActivity";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${instrumentSerif.variable} ${jetbrainsMono.variable}`}>
      <body className="app">
        <ScrollbarActivity />
        <TopNav />
        <main style={{ flex: 1 }}>{children}</main>
      </body>
    </html>
  );
}
