"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { CircleCheckBig, Clock, House, Mail, Menu, Settings, UserRound, X } from "lucide-react";

const nav = [
  { href: "/feed", label: "Jobs", icon: House },
  { href: "/applications", label: "Applied", icon: CircleCheckBig },
  { href: "/profiles", label: "Profiles", icon: UserRound },
  { href: "/inbox", label: "Email integration", icon: Mail },
  { href: "/recent", label: "Recent jobs", icon: Clock },
  { href: "/settings", label: "Settings", icon: Settings },
];

export function Shell({ email, profileName, children }: { email: string; profileName: string; profiles?: { id: string; name: string }[]; children: React.ReactNode }) {
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => {
    setMenuOpen(false);
  }, [pathname]);

  return (
    <div className="flex h-screen flex-col bg-background text-[13px] text-foreground">
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-border bg-white px-3 sm:gap-6 sm:px-4">
        <Link href="/feed" className="text-[19px] font-semibold tracking-tight text-[#2f2496]">
          Applykar
        </Link>
        <nav className="hidden h-full items-stretch gap-1 md:flex">
          {nav.map((item) => {
            const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`flex items-center gap-1.5 whitespace-nowrap border-b-2 px-3 text-[13px] transition-colors ${
                  active ? "border-primary font-medium text-[#2f2496]" : "border-transparent text-muted-foreground hover:text-foreground"
                }`}
              >
                <Icon className="size-[15px]" strokeWidth={1.8} />
                {item.label}
              </Link>
            );
          })}
        </nav>
        <div className="ml-auto hidden items-center gap-2 text-[12px] text-muted-foreground md:flex">
          <span className="rounded-full bg-secondary px-2 py-0.5 text-[11px] font-medium text-secondary-foreground">{profileName}</span>
          <span className="max-w-[200px] truncate">{email}</span>
        </div>
        <Link
          href="/recent"
          className="ml-auto flex h-9 shrink-0 items-center gap-1 rounded-lg border border-border px-2.5 text-[12px] font-medium text-[#2f2496] hover:bg-muted md:hidden"
        >
          <Clock className="size-3.5" strokeWidth={1.8} />
          Recent jobs
        </Link>
        <button
          type="button"
          className="grid size-11 shrink-0 place-items-center rounded-lg text-[#2f2496] hover:bg-muted md:hidden"
          aria-label={menuOpen ? "Close menu" : "Open menu"}
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((o) => !o)}
        >
          {menuOpen ? <X className="size-5" /> : <Menu className="size-5" />}
        </button>
      </header>
      {menuOpen ? (
        <div className="z-50 border-b border-border bg-white shadow-sm md:hidden">
          <nav className="flex flex-col py-1">
            {nav.map((item) => {
              const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
              const Icon = item.icon;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`flex min-h-11 items-center gap-3 px-4 text-[14px] ${
                    active ? "bg-[#f6f4ff] font-medium text-[#2f2496]" : "text-foreground hover:bg-muted"
                  }`}
                >
                  <Icon className="size-4" strokeWidth={1.8} />
                  {item.label}
                </Link>
              );
            })}
          </nav>
          <div className="flex items-center gap-2 border-t border-border px-4 py-3 text-[12px] text-muted-foreground">
            <span className="rounded-full bg-secondary px-2 py-0.5 text-[11px] font-medium text-secondary-foreground">{profileName}</span>
            <span className="truncate">{email}</span>
          </div>
        </div>
      ) : null}
      <main className="min-h-0 flex-1 overflow-hidden">{children}</main>
    </div>
  );
}
