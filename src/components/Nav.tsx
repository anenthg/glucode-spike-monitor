"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const TABS = [
  { href: "/log", label: "Log" },
  { href: "/glucose", label: "Glucose" },
  { href: "/insights", label: "Insights" },
  { href: "/ask", label: "Ask" },
  { href: "/workouts", label: "Workouts" },
  { href: "/upload", label: "Upload" },
  { href: "/history", label: "History" },
];

export function Nav() {
  const pathname = usePathname();
  return (
    <nav className="fixed bottom-0 left-0 right-0 bg-neutral-950 border-t border-neutral-800 flex">
      {TABS.map((t) => {
        const active = pathname === t.href || pathname.startsWith(t.href + "/");
        return (
          <Link
            key={t.href}
            href={t.href}
            className={`flex-1 text-center py-4 text-sm ${
              active ? "text-white font-semibold" : "text-neutral-400"
            }`}
          >
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}
