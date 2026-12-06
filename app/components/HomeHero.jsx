"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  LogIn,
  Moon,
  Pause,
  Play,
  Quote,
  Shuffle,
  Sparkles,
  Star,
  Sun,
  Sunrise,
} from "lucide-react";
import { usePlayer } from "../context/PlayerContext";
import { useAuth } from "../context/AuthContext";
import { useNotificationFeed } from "@/lib/notificationFeed";
import { normalizeNotificationId, normalizeNotificationKind } from "@/lib/notifications";
import { getWorshipSeason } from "@/lib/worshipSeason";
import { homepageLengthLabel } from "@/lib/timeFormat";
import { prefetchSongAudio } from "@/lib/prefetchAudio";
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

const addedLabel = (dateStr, now) => {
  const created = Date.parse(dateStr);
  if (!Number.isFinite(created) || now == null) return "Just added";
  const diff = now - created;
  if (diff < 0) return "Just added";
  const days = Math.floor(diff / 86_400_000);
  if (days <= 0) return "Added today";
  if (days === 1) return "Added yesterday";
  if (days < 7) return `Added ${days} days ago`;
  return "Recently added";
};

// Keep the returning-listener line descriptive: the song's own category
// (Worship, Praise) and length are the useful cues.
const recentlyPlayedMeta = (song) => {
  const category = (song?.category || "").trim();
  const length = homepageLengthLabel(song);
  const parts = [category, length].filter(Boolean);
  if (parts.length) return ` · ${parts.join(" · ")}`;
  return song?.author ? ` — ${song.author}` : "";
};

// These are plain render helpers, not components: the hero is a single
// surface, and calling them inline keeps the whole tree visible to tests that
// walk page.js without a DOM.
const heroArtwork = ({ title }) => (
  <div
    aria-hidden="true"
    className="relative flex h-14 w-14 shrink-0 items-center justify-center rounded-lg border border-neutral-800 bg-[#0f172a] text-2xl font-bold text-white shadow-sm retro-grooves"
  >
    {initialLetter(title)}
  </div>
);

const standoutCard = ({ song, onPlay }) => {
  const length = homepageLengthLabel(song);
  const posture = (song.category || "").trim() || "Worship";

  return (
    <div className="rounded-xl border border-accent/10 bg-white/80 p-4 shadow-2xs">
      <div className="flex items-center justify-between gap-2 text-[10px] font-semibold uppercase leading-none tracking-wider text-neutral-500">
        <span className="flex items-center gap-1.5">
          <Star size={11} className="text-accent" aria-hidden="true" />
          Standout Song
        </span>
        {length && (
          <span className="flex items-center gap-1 font-semibold tabular-nums text-neutral-600">
            <Clock size={10} aria-hidden="true" />
            {length}
          </span>
        )}
      </div>
      <div className="mt-3 flex min-w-0 items-center gap-3">
        {heroArtwork({ title: song.title })}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold leading-5 tracking-tight text-neutral-900">{song.title}</p>
          <p className="mt-0.5 truncate text-xs leading-4 text-neutral-500">
            <span className="font-medium text-accent">{posture}</span>
            <span className="sr-only"> by {song.author || "Unknown artist"}</span>
          </p>
        </div>
        <button
          type="button"
          onClick={onPlay}
          onMouseEnter={() => prefetchSongAudio(song)}
          aria-label={`Play ${song.title}`}
          className="tap-sm flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-full bg-accent text-white shadow-xs transition hover:bg-accent/90 active:scale-95"
        >
          <Play size={14} fill="currentColor" className="ml-0.5" />
        </button>
      </div>
      <div className="mt-3 flex min-h-8 items-center justify-between border-t border-neutral-200/70 pt-2">
        <Link
          href="/library?tab=standouts"
          className="tap-sm group inline-flex items-center gap-1 text-xs font-semibold leading-none text-neutral-600 transition hover:text-accent"
        >
          <span>View Standouts</span>
          <ArrowRight
            size={12}
            aria-hidden="true"
            className="transition-transform group-hover:translate-x-0.5"
          />
        </Link>
      </div>
    </div>
  );
};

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
  <div className="w-full rounded-xl border border-accent/10 bg-white/80 p-4 shadow-2xs">
    <div className="flex min-w-0 items-start gap-2.5">
      <Quote size={14} className="mt-0.5 shrink-0 text-accent/70" aria-hidden="true" />
      <p className="line-clamp-3 text-xs italic leading-5 text-neutral-700 sm:text-[13px]">
        “{verse.text}”
      </p>
    </div>
    <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-neutral-200/70 pt-2">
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
  newestSongs = [],
  featuredSongs = [],
  standoutSong = null,
  onShuffleAll,
  isLoading = false,
}) {
  const {
    activeSong,
    setActiveSong,
    recentlyPlayed,
    hasRealHistory,
    requestOpenPlayer,
  } = usePlayer();
  const { user, profile, loading: authLoading } = useAuth();
  const { items, unread, unreadIds, dismissedIds } = useNotificationFeed();

  // Date.now() is impure, so the clock is read after mount and refreshed hourly.
  // It also keeps "recently added" honest on a tab left open across midnight,
  // and the greeting in step with the listener's clock: the server renders in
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

  // The seven-day window keeps "recently added" honest on a tab left open
  // across midnight; `now` is refreshed hourly above.
  const newThisWeek = useMemo(() => {
    if (now == null) return [];
    const cutoff = now - 7 * 86_400_000;
    return songs.filter((song) => {
      const created = Date.parse(song?.created_at);
      return Number.isFinite(created) && created >= cutoff;
    });
  }, [songs, now]);

  const latestNewSong = newThisWeek[0] || newestSongs[0] || null;
  const latestNewUnplayed = Boolean(
    latestNewSong &&
      newThisWeek.length > 0 &&
      !recentlyPlayed.some((song) => song.id === latestNewSong.id)
  );

  const heroState = useMemo(() => {
    if (activeSong) return "active";
    if (newRelease) return "announcement";
    if (hasRealHistory && latestNewUnplayed) return "new";
    if (hasRealHistory && recentlyPlayed.length > 0) return "returning";
    return "discover";
  }, [activeSong, newRelease, hasRealHistory, latestNewUnplayed, recentlyPlayed.length]);

  // The track the hero is currently about, so the artwork can sit beside the
  // title and the rail can avoid repeating the same song.
  const heroSong = useMemo(() => {
    if (heroState === "active") return activeSong;
    if (heroState === "announcement") return releaseSong;
    if (heroState === "new") return latestNewSong;
    return null;
  }, [heroState, activeSong, releaseSong, latestNewSong]);

  const stats = useMemo(
    () => ({
      total: songs.length,
      artists: new Set(songs.map((song) => song.author).filter(Boolean)).size,
      newCount: newThisWeek.length,
    }),
    [songs, newThisWeek.length]
  );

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

  // WCAG 2.2.2: the capsule updates on its own, so it needs a stop control and
  // has to respect reduced motion. It also only rotates while no track is in
  // the player — the rail shows a standout or the verse instead.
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
              ? "New recording"
              : "New this week",
          title: newRelease?.title || "New release",
          description:
            newRelease?.body ||
            (releaseSong?.author
              ? `New from ${releaseSong.author}.`
              : "Just added to the library."),
        };
      case "new":
        return {
          label: "New this week",
          title: latestNewSong?.title || "New song",
          description: [latestNewSong?.author, addedLabel(latestNewSong?.created_at, now)]
            .filter(Boolean)
            .join(" · "),
        };
      case "returning":
        return {
          label: "Welcome back",
          title: "Pick up where you left off",
          description: recentlyPlayed[0]
            ? `Last played: ${recentlyPlayed[0].title}${recentlyPlayedMeta(recentlyPlayed[0])}`
            : "Your worship songs are ready.",
        };
      default:
        return {
          label: season.label,
          title: season.title,
          description: season.description,
        };
    }
  }, [
    heroState,
    activeSong,
    newRelease,
    releaseSong,
    latestNewSong,
    recentlyPlayed,
    season,
    now,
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
      case "new":
        return latestNewSong
          ? {
              type: "button",
              label: "Listen now",
              icon: Play,
              onClick: () => playSong(latestNewSong, newestSongs),
            }
          : null;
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
    latestNewSong,
    recentlyPlayed,
    featuredSongs,
    newestSongs,
    songs,
    playSong,
    requestOpenPlayer,
    newRelease,
  ]);

  const secondaryAction = useMemo(() => {
    if (heroState === "announcement") {
      return { type: "link", label: "All announcements", href: "/notifications" };
    }
    return {
      type: "button",
      label: "Shuffle All",
      icon: Shuffle,
      onClick: onShuffleAll,
      disabled: songs.length === 0,
    };
  }, [heroState, onShuffleAll, songs.length]);

  const railStandout =
    standoutSong &&
    standoutSong.id !== activeSong?.id &&
    standoutSong.id !== heroSong?.id
      ? standoutSong
      : null;
  const scriptureRail = verseCard({
    verse,
    copyState: verseCopyState,
    paused: versePaused,
    reduceMotion,
    onCopy: copyVerse,
    onPause: () => setVersePaused((prev) => !prev),
    onPrev: () => stepVerse(-1),
    onNext: () => stepVerse(1),
  });

  // The rail adds something the main panel is not already saying: the verse on
  // the quiet discover state, otherwise a standout song when one is available.
  const rightRail =
    heroState === "discover" || !railStandout
      ? scriptureRail
      : standoutCard({
          song: railStandout,
          onPlay: () => playSong(railStandout, songs),
        });

  return (
    <section
      aria-labelledby="home-hero-title"
      className="relative rounded-2xl border border-accent/10 bg-gradient-to-br from-accent/[0.07] via-white to-accent/[0.025] p-4 shadow-2xs sm:p-5 md:p-6"
    >
      <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between xl:gap-6">
        <div className="min-w-0 flex-1 space-y-3.5">
          <div className="flex flex-wrap items-center gap-2">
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
            {season.label && season.label !== heroContent.label && (
              <span className="inline-flex min-h-6.5 items-center rounded-full border border-accent/15 bg-accent/[0.04] px-2.5 py-1 text-[10px] font-semibold uppercase leading-none tracking-wider text-accent">
                {season.label}
              </span>
            )}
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
                <h1 id="home-hero-title" className="page-title leading-tight">
                  <span className="sr-only">Luumbo Home — </span>
                  {heroContent.title}
                </h1>
              </div>
            </div>
            <p className="mt-2 line-clamp-2 max-w-xl text-sm leading-[1.5] text-neutral-600">
              {heroContent.description}
            </p>
          </div>

          <div className="flex flex-col gap-2 pt-0.5 sm:flex-row sm:flex-wrap sm:items-center">
            <div className="flex flex-wrap items-center gap-2 sm:contents">
              {primaryAction &&
                actionButton(
                  primaryAction,
                  "primary",
                  "flex-1 sm:flex-initial whitespace-nowrap px-4 sm:px-5"
                )}
              {secondaryAction &&
                actionButton(
                  secondaryAction,
                  "secondary",
                  "flex-1 sm:flex-initial whitespace-nowrap px-4 sm:px-5"
                )}
            </div>
            <Link
              href="/songs"
              className="group -ml-2.5 inline-flex min-h-11 w-fit items-center gap-1.5 self-start rounded-button px-2.5 text-sm font-semibold text-neutral-600 transition hover:bg-accent/[0.06] hover:text-accent sm:ml-0 sm:self-auto sm:px-3"
            >
              Browse songs{" "}
              <ArrowRight
                size={15}
                aria-hidden="true"
                className="transition-transform group-hover:translate-x-0.5"
              />
            </Link>
          </div>

          {!isLoading && stats.total > 0 && (
            <div className="space-y-2 pt-0.5">
              <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-medium leading-5 text-neutral-500 sm:text-sm">
                <span className="whitespace-nowrap font-bold tabular-nums text-neutral-800">
                  {stats.total} {stats.total === 1 ? "song" : "songs"}
                </span>
                <span aria-hidden="true" className="text-neutral-300">•</span>
                <span className="whitespace-nowrap">
                  {stats.artists > 1 ? (
                    <>
                      <span className="font-bold tabular-nums text-neutral-800">{stats.artists}</span> artists
                    </>
                  ) : (
                    "Worship & Praise"
                  )}
                </span>
              </p>
              {/* Tighter chips (px-2, gap-1) so the whole row fits one line
                  even on a 360-411px phone — wrapping to a second row doubled
                  this block's height in the hero. */}
              <div className="flex flex-wrap items-center gap-1">
                {stats.newCount > 0 && (
                  <a
                    href="#newest-songs"
                    className="tap-sm inline-flex min-h-7.5 items-center gap-1 rounded-full border border-accent/15 bg-white/85 px-2 py-1 text-xs font-semibold leading-none text-accent transition hover:border-accent/30 hover:bg-white"
                  >
                    <Sparkles size={11} aria-hidden="true" />
                    <span>{stats.newCount} recently added</span>
                  </a>
                )}
                {hasRealHistory && recentlyPlayed.length > 0 && (
                  <a
                    href="#recently-played"
                    className="tap-sm inline-flex min-h-7.5 items-center gap-1 rounded-full border border-accent/15 bg-white/85 px-2 py-1 text-xs font-semibold leading-none text-accent transition hover:border-accent/30 hover:bg-white"
                  >
                    <Clock size={11} aria-hidden="true" />
                    <span>Continue Listening</span>
                  </a>
                )}
                <a
                  href="#featured-songs"
                  className="tap-sm inline-flex min-h-7.5 items-center gap-1 rounded-full border border-neutral-200/90 bg-white/80 px-2 py-1 text-xs font-semibold leading-none text-neutral-600 transition hover:border-neutral-300 hover:bg-white hover:text-accent"
                >
                  <Star size={11} aria-hidden="true" />
                  <span>Featured</span>
                </a>
                {!authLoading && !user && (
                  <Link
                    href="/auth"
                    className="tap-sm inline-flex min-h-7.5 items-center gap-1 rounded-full border border-neutral-200/90 bg-white/80 px-2 py-1 text-xs font-semibold leading-none text-neutral-600 transition hover:border-neutral-300 hover:bg-white hover:text-accent"
                  >
                    <LogIn size={11} aria-hidden="true" />
                    <span>Sign in</span>
                  </Link>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="min-w-0 w-full shrink-0 xl:w-76 xl:border-l xl:border-accent/10 xl:pl-6">
          {rightRail}
        </div>
      </div>
    </section>
  );
}
