"use client";
import { usePointerTranslations } from "@/lib/i18n";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import Link from "next/link";
import { useAuth } from "@/lib/store";
import { ThemeSelector } from "@/components/ThemeSelector";
import { runtimePath } from "@/lib/api";
import { assetPath, getHostRuntime, navigatePointer } from "@/lib/host-runtime";
import { Icon } from "@/components/ui";

const NAV = [
  { href: "/dashboard", label: "Overview", icon: "chart", section: "" },
  { href: "/providers", label: "Providers", icon: "plug", section: "Set up" },
  { href: "/models", label: "Models", icon: "box", section: "Set up" },
  { href: "/groups", label: "Model groups", icon: "layers", section: "Set up" },
  { href: "/instances", label: "Apps and keys", icon: "key", section: "Set up" },
  { href: "/test-model", label: "Test model", icon: "flask", section: "Try and tune" },
  { href: "/routing", label: "Search and vision", icon: "eye", section: "Try and tune" },
] as const;

const isCurrent = (pathname: string, href: string) => pathname.startsWith(href)
  || href === "/instances" && pathname.startsWith("/keys") || href === "/providers" && pathname.startsWith("/connections");

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  const translateInterface = usePointerTranslations();

  const pathname = usePathname();
  const { user, loading, hydrate, logout } = useAuth();
  const [navigationOpen, setNavigationOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);

  useEffect(() => { setNavigationOpen(false); }, [pathname]);

  useEffect(() => {
    hydrate();
  }, [hydrate]);

  useEffect(() => {
    if (!loading && !user) navigatePointer(runtimePath("/login"));
  }, [loading, user]);

  if (loading) return <div className="center-screen">{translateInterface("Loading…")}</div>;
  if (!user) return <div className="center-screen">{translateInterface("Redirecting…")}</div>;

  if (getHostRuntime()?.navigation === "host") return (
    <div className="settings-content">
      <div className="settings-page">{children}</div>
      <footer className="settings-attribution">
        <a href="https://opencodex.me/" target="_blank" rel="noreferrer">{translateInterface("OpenCodex, MIT licence")}</a>
        <a href={assetPath("/icons/brands/NOTICE.txt")} target="_blank" rel="noreferrer">{translateInterface("Icon licences")}</a>
      </footer>
    </div>
  );

  const sections = ["", "Set up", "Try and tune"];
  const current = NAV.find(item => isCurrent(pathname, item.href))?.label ?? (pathname.startsWith("/admin") ? "Admin" : "");
  return (
    <div className="shell">
      <aside className="sidebar" onKeyDown={(event) => {
        if (event.key === "Escape" && navigationOpen) {
          setNavigationOpen(false);
          menuButton.current?.focus();
        }
      }}>
        <div className="sidebar-heading">
          <div className="brand"><strong>Pointer</strong><small>{translateInterface("AI gateway")}</small></div>
          {current && <span className="sidebar-where">{translateInterface(current)}</span>}
          <button ref={menuButton} className="navigation-toggle" aria-expanded={navigationOpen}
            aria-controls="pointer-navigation" onClick={() => setNavigationOpen(!navigationOpen)}>
            <Icon name={navigationOpen ? "x" : "menu"} />{navigationOpen ? translateInterface("Close menu") : translateInterface("Menu")}
          </button>
        </div>
        <div id="pointer-navigation" className={`sidebar-content ${navigationOpen ? "is-open" : ""}`}>
        <nav aria-label="Pointer">
        {sections.map(section => <div className="nav-group" key={section}>
          {section && <p className="nav-heading">{translateInterface(section)}</p>}
          {NAV.filter(item => item.section === section).map((item) => (
            <Link key={item.href} href={item.href} aria-current={isCurrent(pathname, item.href) ? "page" : undefined}
              className={`nav-link ${isCurrent(pathname, item.href) ? "active" : ""}`}>
              <Icon name={item.icon} />{translateInterface(item.label)}
            </Link>
          ))}
        </div>)}
        {user.role === "admin" && <div className="nav-group"><p className="nav-heading">{translateInterface("Admin")}</p>
          <Link href="/admin" aria-current={pathname.startsWith("/admin") ? "page" : undefined} className={`nav-link ${pathname.startsWith("/admin") ? "active" : ""}`}><Icon name="shield" />{translateInterface("Admin")}</Link></div>}
        </nav>
        <div className="sidebar-footer">
          <div className="sidebar-account"><span className="avatar" aria-hidden="true">{user.name.split(/\s+/).filter(Boolean).slice(0, 2).map(word => word[0]).join("").toUpperCase()}</span><span><strong>{user.name}</strong><small>{user.email}</small></span>
            <button className="icon-button" onClick={logout} aria-label={translateInterface("Sign out")} title={translateInterface("Sign out")}><Icon name="logout" /></button></div>
          <ThemeSelector />
          <div className="sidebar-links">
            <a className="third-party-link" href="https://opencodex.me/" target="_blank" rel="noreferrer">{translateInterface("Powered by OpenCodex, MIT licence")}</a>
            <a className="third-party-link" href={assetPath("/icons/brands/NOTICE.txt")} target="_blank" rel="noreferrer">
              {translateInterface("Icon licences")}</a>
          </div>
        </div>
        </div>
      </aside>
      <main className="main"><div className="pointer-page" data-screen={pathname.split("/")[1] || "dashboard"}>{children}</div></main>
    </div>
  );
}
