"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Home, Library, LogIn, ShieldCheck, Music, ChevronRight, Bell } from "lucide-react";
import { useAuth } from "@/app/context/AuthContext";
import { usePlayer } from "@/app/context/PlayerContext";
import { useNotificationFeed } from "@/lib/notificationFeed";
import { useLibraryNudge } from "@/lib/libraryNudge";
import SongAvatar from "@/app/components/SongAvatar";

const Sidebar = () => {
  const pathname = usePathname();
  const { user, isAdmin, profile } = useAuth();
  const { activeSong, recentlyPlayed, setActiveSong } = usePlayer();
  const { unread } = useNotificationFeed();
  const standoutsNudge = useLibraryNudge();

  const navRoutes = [
    { icon: Home, label: "Home", active: pathname === "/", href: "/" },
    { icon: Music, label: "Songs", active: pathname === "/songs", href: "/songs" },
    { icon: Library, label: "Library", active: pathname === "/library" || pathname === "/playlists" || pathname.startsWith("/playlists/"), href: "/library", dot: standoutsNudge.active, dotLabel: `New ${standoutsNudge.reasonLabel}` },
    // Always listed: a fixed entry point listeners can learn and return to,
    // even while the feed has nothing in it.
    { icon: Bell, label: "Notifications", active: pathname === "/notifications", href: "/notifications", badge: unread },
    ...(isAdmin ? [{ icon: ShieldCheck, label: "Admin", active: pathname === "/admin", href: "/admin" }] : []),
  ];

  return (
    <aside className="sticky top-0 hidden h-full w-[240px] flex-shrink-0 md:flex lg:w-[260px] bg-white border-r border-neutral-200">
      <div className="flex h-full w-full flex-col p-5 pb-22">

        {/* Brand */}
        <Link href="/" className="mb-5 flex items-center px-1 outline-none focus-visible:ring-2 focus-visible:ring-accent/50 rounded-lg">
          <h2 className="text-[18px] font-bold tracking-tight text-neutral-900 leading-none">
            Luumbo
          </h2>
        </Link>

        {/* Navigation */}
        <nav aria-label="Navigation" className="flex flex-col gap-y-0.5">
          {navRoutes.map((item) => (
            <Link
              key={item.label}
              href={item.href}
              aria-current={item.active ? "page" : undefined}
              aria-label={item.dot ? `Library — ${item.dotLabel}` : undefined}
              className={`flex items-center gap-x-3 rounded-lg px-3 py-2 text-sm font-semibold tracking-tight transition-all duration-200 outline-none focus-visible:ring-2 focus-visible:ring-accent/50 ${
                item.active
                  ? "bg-accent/8 text-accent"
                  : "text-neutral-500 hover:bg-neutral-50 hover:text-neutral-900"
              }`}
            >
              <item.icon size={16} strokeWidth={item.active ? 2.5 : 2} />
              <span>{item.label}</span>
              {item.dot && (
                <span
                  aria-hidden="true"
                  title={item.dotLabel}
                  className="ml-auto h-2 w-2 shrink-0 rounded-full bg-accent shadow-[0_0_0_2px_rgba(255,255,255,0.9)]"
                />
              )}
              {item.badge > 0 && (
                <span className="ml-auto flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-xs font-bold leading-none text-white">
                  {item.badge}
                </span>
              )}
            </Link>
          ))}
        </nav>

        {/* Recently Played */}
        {recentlyPlayed.length > 0 && (
          <>
            <div className="my-3 border-t border-neutral-100" />
            <p className="mb-1.5 px-3 text-xs font-bold uppercase tracking-wider text-neutral-500">
              Recent
            </p>
            <div className="flex flex-col gap-y-0.5">
              {recentlyPlayed.slice(0, 7).map((song) => (
                <button
                  key={song.id}
                  type="button"
                  onClick={() => setActiveSong(song, recentlyPlayed)}
                  className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-1.5 text-left transition-all duration-200 outline-none focus-visible:ring-2 focus-visible:ring-accent/50 ${
                    activeSong?.id === song.id
                      ? "bg-accent/8 text-neutral-900 font-semibold"
                      : "text-neutral-600 hover:bg-neutral-50 hover:text-neutral-900"
                  }`}
                >
                  <SongAvatar title={song.title} size="xs" variant="mono" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-semibold text-neutral-900">{song.title}</p>
                    <p className="mt-0.5 truncate text-xs font-medium text-neutral-500">{song.author}</p>
                  </div>
                </button>
              ))}
            </div>
          </>
        )}

        {/* Spacer */}
        <div className="flex-1" />

        {/* Bottom — User Profile or Sign In */}
        <div className="mt-6 border-t border-neutral-200 pt-5">
          {user ? (
            <Link
              href="/account"
              className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-all duration-200 hover:bg-neutral-50 outline-none focus-visible:ring-2 focus-visible:ring-accent/50"
            >
              <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent/10 text-xs font-bold text-accent">
                {profile?.first_name?.[0] || user.email?.[0]?.toUpperCase() || "U"}
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-semibold text-neutral-900">
                  {profile?.first_name || user.email?.split("@")[0] || "User"}
                </p>
                <p className="truncate text-xs text-neutral-500 font-medium">
                  {isAdmin ? "Admin" : "Member"}
                </p>
              </div>
              <ChevronRight size={13} className="text-neutral-400" />
            </Link>
          ) : (
            <Link
              href="/auth"
              className="flex items-center justify-center gap-x-2 rounded-xl bg-accent px-3 py-2 text-sm font-bold tracking-tight text-white shadow-sm transition-all duration-200 hover:bg-accent/90 outline-none focus-visible:ring-2 focus-visible:ring-accent/50"
            >
              <LogIn size={15} />
              <span>Sign In</span>
            </Link>
          )}
        </div>
      </div>
    </aside>
  );
};

export default Sidebar;
