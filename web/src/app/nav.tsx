"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, type ReactNode } from "react";

type Item = { href: string; label: string; icon: ReactNode };

const svg = (d: ReactNode) => (
  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {d}
  </svg>
);

// On a phone the first five sit in the tab bar; the rest are under More.
const PRIMARY: Item[] = [
  { href: "/inbox", label: "Inbox", icon: svg(<><path d="M4 13h4l1.5 3h5L16 13h4" /><path d="M5 5h14l1 8v6H4v-6z" /></>) },
  { href: "/ideas", label: "Ideas", icon: svg(<><path d="M9 18h6M10 21h4" /><path d="M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z" /></>) },
  { href: "/plans", label: "Plans", icon: svg(<><path d="M8 4h8v3H8z" /><path d="M6 6H5v15h14V6h-1" /><path d="M9 12h6M9 16h4" /></>) },
  { href: "/shoot", label: "Shoot", icon: svg(<><path d="M3 8h3l2-3h8l2 3h3v11H3z" /><circle cx="12" cy="13" r="3.5" /></>) },
  { href: "/board", label: "Board", icon: svg(<><path d="M4 4h4v16H4zM10 4h4v10h-4zM16 4h4v13h-4z" /></>) },
];
const MORE: Item[] = [
  { href: "/library", label: "Library", icon: null },
  { href: "/finals", label: "Captions", icon: null },
  { href: "/settings", label: "Settings", icon: null },
];
const ALL = [...PRIMARY, ...MORE];

const isActive = (path: string, href: string) => path === href || path.startsWith(`${href}/`);

export function Nav({ user }: { user: ReactNode }) {
  const path = usePathname() ?? "";
  // The menu belongs to the page it was opened on, so it's closed again once you go somewhere.
  const [openOn, setOpenOn] = useState<string | null>(null);
  const moreOpen = openOn === path;
  const setMoreOpen = (open: boolean) => setOpenOn(open ? path : null);
  const moreActive = MORE.some((m) => isActive(path, m.href));

  return (
    <>
      <header className="sticky top-0 z-20 border-b border-line bg-background/90 pt-[env(safe-area-inset-top)] backdrop-blur">
        <nav className="mx-auto flex max-w-5xl items-center gap-5 px-4 py-3 text-sm">
          <Link href="/library" className="font-semibold tracking-tight">
            ShotListed
          </Link>
          {ALL.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              aria-current={isActive(path, item.href) ? "page" : undefined}
              className="hidden text-muted hover:text-foreground aria-[current=page]:text-foreground md:inline"
            >
              {item.label}
            </Link>
          ))}
          <span className="ml-auto flex items-center">{user}</span>
        </nav>
      </header>

      {/* Phone: tab bar at the bottom, clear of the home indicator */}
      <div className="md:hidden">
        {moreOpen && <button type="button" aria-label="Close menu" className="fixed inset-0 z-30 bg-black/40" onClick={() => setMoreOpen(false)} />}
        {moreOpen && (
          <div className="fixed inset-x-3 bottom-[calc(4.25rem+env(safe-area-inset-bottom))] z-40 flex flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-lg">
            {MORE.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                aria-current={isActive(path, item.href) ? "page" : undefined}
                className="border-b border-line px-4 py-3.5 text-[15px] last:border-b-0 aria-[current=page]:text-accent"
              >
                {item.label}
              </Link>
            ))}
          </div>
        )}
        <nav className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-background/95 pb-[env(safe-area-inset-bottom)] backdrop-blur">
          <div className="mx-auto grid max-w-md grid-cols-6">
            {PRIMARY.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                aria-current={isActive(path, item.href) ? "page" : undefined}
                className="flex h-16 flex-col items-center justify-center gap-1 text-[11px] text-muted aria-[current=page]:text-accent"
              >
                {item.icon}
                {item.label}
              </Link>
            ))}
            <button
              type="button"
              aria-expanded={moreOpen}
              onClick={() => setMoreOpen(!moreOpen)}
              className={`flex h-16 flex-col items-center justify-center gap-1 text-[11px] ${moreActive || moreOpen ? "text-accent" : "text-muted"}`}
            >
              {svg(<><circle cx="5" cy="12" r="1.2" /><circle cx="12" cy="12" r="1.2" /><circle cx="19" cy="12" r="1.2" /></>)}
              More
            </button>
          </div>
        </nav>
      </div>
    </>
  );
}
