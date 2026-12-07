"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Moon,
  Pause,
  Play,
  Quote,
  Shuffle,
  Sparkles,
  Sun,
  Sunrise,
} from "lucide-react";
import { usePlayer } from "../context/PlayerContext";
import { useAuth } from "../context/AuthContext";
import { useNotificationFeed } from "@/lib/notificationFeed";
import { normalizeNotificationId, normalizeNotificationKind } from "@/lib/notifications";
import { getWorshipSeason } from "@/lib/worshipSeason";
import { initialLetter } from "./SongAvatar";

const verses = [
  { ref: "Psalm 150:6", text: "Let everything that has breath praise the Lord." },
  { ref: "Psalm 95:1", text: "Oh come, let us sing to the Lord; let us make a joyful noise to the rock of our salvation!" },
  { ref: "Psalm 100:1-2", text: "Make a joyful noise to the Lord, all the earth! Serve the Lord with gladness!" },
  { ref: "Colossians 3:16", text: "Let the word of Christ dwell in you richly, singing psalms and hymns and spiritual songs." },
  { ref: "Psalm 96:1", text: "Oh sing to the Lord a new song; sing to the Lord, all the earth!" },
  { ref: "Ephesians 5:19", text: "Addressing one another in psalms and hymns and spiritual songs, singing and making melody to the Lord." },
];

const greetingFor = (hour) => {
  if (hour < 12) return { text: "Good morning", icon: Sunrise };
  if (hour < 18) return { text: "Good afternoon", icon: Sun };
  return { text: "Good evening", icon: Moon };
};

// Plain render helpers keep the hero's small UI tree easy to follow.
const heroArtwork = ({ title }) => (
  <div
    aria-hidden="true"
    className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-neutral-800 bg-[#0f172a] text-xl font-bold text-white shadow-sm retro-grooves sm:h-14 sm:w-14 sm:text-2xl"
  >
    {initialLetter(title)}
  </div>
);

const verseCard = ({
  verse,
  copyState,
  paused,
  reduceMotion,
  onCopy,
  onPause,
  onPrev,
  onNext,
}) => (
  <div className="w-full rounded-xl border border-accent/10 bg-white/80 p-3 shadow-2xs sm:p-4">
    <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-neutral-500">
      <Quote size={13} className="shrink-0 text-accent/70" aria-hidden="true" />
      <span>A verse for this moment</span>
    </div>
    <p className="mt-2 line-clamp-2 text-xs italic leading-[1.45] text-neutral-700 sm:line-clamp-3 sm:text-[13px] sm:leading-5">
      “{verse.text}”
    </p>
    <div className="mt-2 flex items-center justify-between gap-2 border-t border-neutral-200/70 pt-1.5 sm:mt-2.5 sm:pt-2">
      <p className="min-w-0 truncate text-xs font-semibold leading-none text-accent">{verse.ref}</p>
      <div className="-mr-1.5 flex shrink-0 items-center gap-0.5">
        <button
          type="button"
          onClick={onPrev}
          aria-label="Previous verse"
          className="tap-sm flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-neutral-500 transition hover:bg-neutral-100 hover:text-neutral-800 active:scale-95"
        >
          <ChevronLeft size={14} aria-hidden="true" />
        </button>
        {!reduceMotion && (
          <button
            type="button"
            onClick={onPause}
            aria-pressed={paused}
            aria-label={paused ? "Resume verse rotation" : "Pause verse rotation"}
            title={paused ? "Resume verse rotation" : "Pause verse rotation"}
            className="tap-sm flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-neutral-500 transition hover:bg-neutral-100 hover:text-neutral-800 active:scale-95"
          >
            {paused ? <Play size={13} aria-hidden="true" /> : <Pause size={13} aria-hidden="true" />}
          </button>
        )}
        <button
          type="button"
          onClick={onNext}
          aria-label="Next verse"
          className="tap-sm flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-neutral-500 transition hover:bg-neutral-100 hover:text-neutral-800 active:scale-95"
        >
          <ChevronRight size={14} aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={onCopy}
          aria-label={copyState === "copied" ? "Verse copied" : "Copy verse"}
          title="Copy verse"
          className="tap-sm flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-neutral-500 transition hover:bg-neutral-100 hover:text-neutral-800 active:scale-95"
        >
          {copyState === "copied" ? (
            <Check size={14} className="font-bold text-accent" aria-hidden="true" />
          ) : (
            <Copy size={14} aria-hidden="true" />
          )}
        </button>
      </div>
    </div>
    {copyState === "failed" && (
      <p role="alert" className="mt-2 text-xs font-semibold leading-4 text-red-600">
        Couldn’t copy — select the verse and copy it by hand.
      </p>
    )}
    <span role="status" className="sr-only">
      {copyState === "copied" ? "Verse copied" : ""}
    </span>
  </div>
);

const actionButton = (action, variant, extraClassName = "") => {
  const Icon = action.icon;
  const baseClassName = variant === "primary" ? "btn-primary" : "btn-secondary";
  const className = `${baseClassName} cursor-pointer active:scale-95${extraClassName ? ` ${extraClassName}` : ""}`;
  const content = (
    <>
      {Icon && <Icon size={16} aria-hidden="true" />}
      <span>{action.label}</span>
    </>
  );

  if (action.type === "link") {
    return (
      <Link href={action.href} className={className}>
        {content}
      </Link>
    );
  }

  return (
    <button
      type="button"
      onClick={action.onClick}
      disabled={action.disabled}
      className={className}
    >
      {content}
    </button>
  );
};

export default function HomeHero({
  songs = [],
  featuredSongs = [],
  onShuffleAll,
}) {
  const {
    activeSong,
    setActiveSong,
    recentlyPlayed,
    hasRealHistory,
    requestOpenPlayer,
  } = usePlayer();
  const { profile } = useAuth();
  const { items, unread, unreadIds, dismissedIds } = useNotificationFeed();

  // Date.now() is impure, so the clock is read after mount and refreshed hourly.
  // The greeting stays in step with the listener's clock: the server renders in
  // its own timezone, so reading the hour during render mismatched on hydration.
  const [now, setNow] = useState(null);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const interval = setInterval(tick, 60 * 60 * 1000);
    return () => clearInterval(interval);
  }, []);

  const season = useMemo(
    () => getWorshipSeason(now == null ? undefined : new Date(now)),
    [now]
  );
  const greeting =
    now == null ? { text: "Welcome", icon: Sparkles } : greetingFor(new Date(now).getHours());
  const GreetingIcon = greeting.icon;
  const userName = profile?.first_name || null;

  const newRelease = useMemo(() => {
    if (!unread) return null;
    const unreadSet = new Set(unreadIds || []);
    const dismissed = new Set(dismissedIds || []);
    return (
      (items || []).find((item) => {
        const id = normalizeNotificationId(item.id);
        if (id === null || !unreadSet.has(id) || dismissed.has(id)) return false;
        const kind = normalizeNotificationKind(item.kind);
        return kind === "release" || kind === "update";
      }) || null
    );
  }, [items, unread, unreadIds, dismissedIds]);

  const releaseSong = useMemo(() => {
    const match = /^\/share\/([^/?#]+)/.exec(newRelease?.url || "");
    if (!match) return null;
    const id = decodeURIComponent(match[1]);
    return songs.find((song) => String(song.id) === id) || null;
  }, [newRelease, songs]);

  const heroState = useMemo(() => {
    if (activeSong) return "active";
    if (newRelease) return "announcement";
    if (hasRealHistory && recentlyPlayed.length > 0) return "returning";
    return "discover";
  }, [activeSong, newRelease, hasRealHistory, recentlyPlayed.length]);

  // Keep the current or just-played track tied to the greeting and resume action.
  const heroSong = useMemo(() => {
    if (heroState === "active") return activeSong;
    if (heroState === "announcement") return releaseSong;
    if (heroState === "returning") return recentlyPlayed[0] || null;
    return null;
  }, [heroState, activeSong, releaseSong, recentlyPlayed]);

  const playSong = useCallback(
    (song, queue) => {
      if (!song) return;
      setActiveSong(song, queue && queue.length > 0 ? queue : songs);
    },
    [setActiveSong, songs]
  );

  // Scripture capsule -------------------------------------------------------
  const [verseIndex, setVerseIndex] = useState(0);
  const [verseCopyState, setVerseCopyState] = useState("idle");
  const [versePaused, setVersePaused] = useState(false);
  const [reduceMotion, setReduceMotion] = useState(false);

  const verseList = useMemo(() => {
    if (!season.verse) return verses;
    return [season.verse, ...verses.filter((verse) => verse.ref !== season.verse.ref)];
  }, [season]);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReduceMotion(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  // WCAG 2.2.2: the verse rotates only while nothing is playing, and it can be
  // paused manually. The verse remains visible while playback is active.
  useEffect(() => {
    if (activeSong || versePaused || reduceMotion) return;
    const interval = setInterval(() => {
      setVerseIndex((prev) => (prev + 1) % verseList.length);
    }, 10000);
    return () => clearInterval(interval);
  }, [activeSong, versePaused, reduceMotion, verseList.length]);

  const verse = verseList[verseIndex] || verses[0];
  const [copyAttempt, setCopyAttempt] = useState(0);

  const copyVerse = useCallback(async () => {
    const current = verseList[verseIndex] || verses[0];
    const text = `"${current.text}" — ${current.ref}`;
    try {
      // navigator.clipboard is absent outside secure contexts, which throws
      // here rather than failing the write quietly.
      await navigator.clipboard.writeText(text);
      setVerseCopyState("copied");
    } catch {
      setVerseCopyState("failed");
    }
    // Repeated taps restart the confirmation window instead of letting an
    // earlier timer clear the new state early.
    setCopyAttempt((attempt) => attempt + 1);
  }, [verseIndex, verseList]);

  useEffect(() => {
    if (verseCopyState === "idle") return;
    const timer = setTimeout(() => setVerseCopyState("idle"), 2500);
    return () => clearTimeout(timer);
  }, [verseCopyState, copyAttempt]);

  const stepVerse = useCallback(
    (direction) => {
      setVersePaused(true);
      setVerseIndex((prev) => (prev + direction + verseList.length) % verseList.length);
    },
    [verseList.length]
  );

  // Content per state ------------------------------------------------------
  const heroContent = useMemo(() => {
    switch (heroState) {
      case "active":
        return {
          label: "In your player",
          title: activeSong?.title || "Untitled",
          description: activeSong?.author || "Ready to keep listening.",
        };
      case "announcement":
        return {
          label:
            normalizeNotificationKind(newRelease?.kind) === "update"
              ? "Library update"
              : "New recording",
          title: newRelease?.title || "New release",
          description: null,
        };
      case "returning":
        return {
          label: "Last played",
          title: recentlyPlayed[0]?.title || "Your music is ready",
          description: recentlyPlayed[0]?.author || null,
        };
      default:
        return {
          label: null,
          title: "Make room for worship",
          description: null,
        };
    }
  }, [
    heroState,
    activeSong,
    newRelease,
    releaseSong,
    recentlyPlayed,
  ]);

  const primaryAction = useMemo(() => {
    switch (heroState) {
      case "active":
        return { type: "button", label: "Open player", icon: ArrowRight, onClick: requestOpenPlayer };
      case "announcement":
        if (releaseSong) {
          return {
            type: "button",
            label: "Listen now",
            icon: Play,
            onClick: () => playSong(releaseSong, songs),
          };
        }
        return {
          type: "link",
          label: "Open announcement",
          href: newRelease?.url || "/notifications",
        };
      case "returning":
        return recentlyPlayed[0]
          ? {
              type: "button",
              label: "Continue listening",
              icon: Play,
              onClick: () => playSong(recentlyPlayed[0], recentlyPlayed),
            }
          : null;
      default:
        return featuredSongs[0]
          ? {
              type: "button",
              label: "Start listening",
              icon: Play,
              onClick: () => playSong(featuredSongs[0], featuredSongs),
            }
          : null;
    }
  }, [
    heroState,
    releaseSong,
    recentlyPlayed,
    featuredSongs,
    songs,
    playSong,
    requestOpenPlayer,
    newRelease,
  ]);

  const showShuffleAction = heroState === "discover" && songs.length > 0;
  const scripturePanel = verseCard({
    verse,
    copyState: verseCopyState,
    paused: versePaused,
    reduceMotion,
    onCopy: copyVerse,
    onPause: () => setVersePaused((prev) => !prev),
    onPrev: () => stepVerse(-1),
    onNext: () => stepVerse(1),
  });

  return (
    <section
      aria-labelledby="home-hero-title"
      className="relative rounded-2xl border border-accent/10 bg-gradient-to-br from-accent/[0.065] via-white to-accent/[0.025] p-3 shadow-2xs sm:p-5 md:p-6"
    >
      <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between xl:gap-6">
        <div className="min-w-0 flex-1 space-y-3 sm:space-y-3.5">
          <div>
            <span className="inline-flex min-h-6.5 max-w-full items-center gap-1.5 rounded-full border border-accent/10 bg-accent/[0.05] px-2.5 py-1 text-xs font-semibold leading-none text-neutral-700">
              <GreetingIcon size={12} className="shrink-0 text-accent" aria-hidden="true" />
              <span className="min-w-0 truncate">
                {greeting.text}
                {userName && (
                  <>
                    , <strong className="font-bold text-neutral-900">{userName}</strong>
                  </>
                )}
              </span>
            </span>
          </div>

          <div>
            <div className="flex min-w-0 items-center gap-3.5">
              {heroSong && <div className="shrink-0">{heroArtwork({ title: heroSong.title })}</div>}
              <div className="min-w-0 flex-1">
                {heroContent.label && (
                  <p className="mb-1 text-[10px] font-semibold uppercase leading-none tracking-wider text-accent">
                    {heroContent.label}
                  </p>
                )}
                <h1 id="home-hero-title" className="page-title leading-tight sm:text-2xl">
                  <span className="sr-only">Luumbo Home — </span>
                  {heroContent.title}
                </h1>
                {heroContent.description && (
                  <p className="mt-0 line-clamp-2 max-w-xl text-[13px] leading-5 text-neutral-600 sm:text-sm sm:leading-5">
                    {heroContent.description}
                  </p>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            {primaryAction &&
              actionButton(primaryAction, "primary", "whitespace-nowrap px-4 sm:px-5")}
            {showShuffleAction &&
              actionButton(
                { type: "button", label: "Shuffle all", icon: Shuffle, onClick: onShuffleAll },
                "secondary",
                "whitespace-nowrap px-4 sm:px-5"
              )}
            <Link
              href="/songs"
              className="group inline-flex min-h-11 items-center gap-1.5 rounded-button px-3 text-sm font-semibold text-neutral-600 transition hover:bg-accent/[0.06] hover:text-accent"
            >
              Browse songs{" "}
              <ArrowRight
                size={15}
                aria-hidden="true"
                className="transition-transform group-hover:translate-x-0.5"
              />
            </Link>
          </div>

        </div>

        <div className="min-w-0 w-full shrink-0 xl:w-76 xl:border-l xl:border-accent/10 xl:pl-6">
          {scripturePanel}
        </div>
      </div>
    </section>
  );
}
