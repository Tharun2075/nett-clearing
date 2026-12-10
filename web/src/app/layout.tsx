import type { Metadata } from "next";
import { Inter, JetBrains_Mono, Space_Grotesk } from "next/font/google";
import Link from "next/link";
import type { ReactNode } from "react";
import { ThemeToggle } from "@/components/ThemeToggle";
import { Providers } from "./providers";
import "./tokens.css";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });
const grotesk = Space_Grotesk({ subsets: ["latin"], weight: ["500", "700"], variable: "--font-grotesk", display: "swap" });
const mono = JetBrains_Mono({ subsets: ["latin"], weight: ["400", "500"], variable: "--font-mono", display: "swap" });

export const metadata: Metadata = {
  title: { default: "Nett: settle a circle of invoices with one small payment", template: "%s · Nett" },
  description: "Nett is an autonomous clearing agent that settles a circle of B2B invoices with one policy-bounded net payment.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${grotesk.variable} ${mono.variable}`} suppressHydrationWarning>
      <body>
        <Providers>
          <header className="top">
            <Link href="/" className="brand" aria-label="Nett home">Nett</Link>
            <nav aria-label="Main">
              <Link href="/docs">Docs</Link>
              <a href="https://youtu.be/MJkzdUa5WSM" target="_blank" rel="noreferrer">Video</a>
              <a href="https://github.com/Tharun2075/nett-clearing" target="_blank" rel="noreferrer">Code</a>
              <ThemeToggle />
            </nav>
          </header>
          {children}
          <footer className="foot">
            Testnet only. Aevum chain 44005, test dollars (tUSD8) with no value. No paymaster: gas is paid in test QDAY.
          </footer>
        </Providers>
      </body>
    </html>
  );
}
