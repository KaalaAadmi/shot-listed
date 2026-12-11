import type { Metadata, Viewport } from "next";
import { GeistSans } from "geist/font/sans";
import { GeistMono } from "geist/font/mono";
import { ClerkProvider, Show, UserButton } from "@clerk/nextjs";
import { Nav } from "./nav";
import "./globals.css";

export const metadata: Metadata = {
  title: "ShotListed",
  description: "Turn saved reels into plans you can shoot and edit.",
  appleWebApp: { capable: true, title: "ShotListed", statusBarStyle: "default" },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover" };

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <ClerkProvider>
      <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable} h-full antialiased`}>
        <body className="flex min-h-full flex-col font-sans">
          <Show when="signed-in">
            <Nav user={<UserButton />} />
          </Show>
          <main className="mx-auto flex w-full min-w-0 max-w-5xl flex-1 flex-col px-4 pt-6 pb-[calc(5.5rem+env(safe-area-inset-bottom))] md:pb-6">{children}</main>
        </body>
      </html>
    </ClerkProvider>
  );
}
