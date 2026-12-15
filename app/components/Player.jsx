"use client";

import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { useRouter, usePathname } from "next/navigation";

import { apiFetch } from "@/lib/apiFetch";
import { getAudioPublicUrl } from "@/lib/audioUrl";
import { getSongArtwork } from "@/lib/artwork";
import { pickNextSong } from "@/lib/playbackQueue";
import { isSongDownloaded } from "@/lib/downloadManager";
import { usePlayer, PLAYBACK_POSITION_KEY } from "../context/PlayerContext";
import { reportPlayback } from "../context/playbackStatus";
import {
  Play,
  Pause,
  Volume,
  VolumeX,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  ChevronDown,
  Heart,
  AlertTriangle,
  ListMusic,
  Share2,
  Check,
  Download,
} from "lucide-react";
import { getCachedAudioUrl, evictCachedAudio } from "@/lib/cacheUtils";
import SongAvatar, { VinylArtwork } from "./SongAvatar";
import { SleepTimerControl } from "./SleepTimer";
import { ThinProgress, SeekBar, TimeReadout } from "./PlayerProgress";
import PlayerQueue from "./PlayerQueue";
import SongOverflowMenu from "./SongOverflowMenu";
import { useAuth } from "../context/AuthContext";

const PLAYBACK_RATES = [0.75, 1, 1.25, 1.5];
const REPEAT_ORDER = ["off", "all", "one"];
const REPEAT_LABELS = {
  off: "Repeat off",
  all: "Repeat queue",
  one: "Repeat this song",
};
const SEEK_STEP = 5;
const SWIPE_CLOSE_DISTANCE = 80;
// A track gets this many reloads (and, separately, this many rejected
// play() restarts) before the queue is allowed to move on. One attempt was
// too few: a single stalled range request used to skip a perfectly good song.
const MAX_AUTO_RETRIES = 3;
const AUTO_ADVANCE_DELAY = 1200;
// Backoff between attempts to restart a play() that was rejected.
const PLAY_RETRY_DELAYS = [500, 1000, 2000];
const PREV_DOUBLE_PRESS_WINDOW = 2000;
// Debounce physical earphone jack insertion/removal bounce so playback never
// fires into a half-seated connector or reacts twice to one unplug event.
const DEVICE_SETTLE_MS = 700;
// Window around an OS pause within which a devicechange is treated as an unplug.
const DEVICE_PAUSE_CORRELATION_MS = 1000;

const Player = () => {
  const audioRef = useRef(null);
  const {
    activeSong: song,
    queue,
    setActiveSong: onSongSelect,
    playRequestId = 0,
    recordPlayStart = () => {},
    restorePlayback,
    allSongs,
    sleepTimerStopSignal,
    volume,
    setVolume,
    isMuted,
    setIsMuted,
    isShuffle,
    setIsShuffle,
    repeatMode,
    setRepeatMode,
    addToQueueNext,
    removeFromQueue,
    clearQueue,
    moveInQueue,
    togglePlaySignal = 0,
    openPlayerSignal = 0,
  } = usePlayer();

  // Skip/auto-advance queue. Pages normally pass the visible list as the
  // queue; fall back to the full library so next/previous still work when a
  // song was started without one (share links, single-song deep links). Keep
  // the first fallback snapshot for this listen: opening another page refreshes
  // the global catalogue, and letting that swap the queue mid-listen can make
  // the next-track lookup fail and stop playback.
  const fallbackQueueRef = useRef(null);
  const songs = useMemo(() => {
    if (queue && queue.length > 0) return queue;
    const fallback = allSongs || [];
    if (
      fallback.length > 0 &&
      (!fallbackQueueRef.current ||
        !fallbackQueueRef.current.some((item) => item.id === song?.id))
    ) {
      fallbackQueueRef.current = fallback;
    }
    return fallbackQueueRef.current || fallback;
  }, [queue, allSongs, song?.id]);
  // Only an explicit queue can be reordered — the library fallback is not ours
  // to edit.
  const queueEditable = queue.length > 0;

  const [isPlaying, setIsPlaying] = useState(false);
  const [isLiked, setIsLiked] = useState(false);
  const [isLikePending, setIsLikePending] = useState(false);
  const [duration, setDuration] = useState(0);
  const [audioUrl, setAudioUrl] = useState(null);
  const [audioSongId, setAudioSongId] = useState(null);
  const [isBuffering, setIsBuffering] = useState(false);
  const [showFullPlayer, setShowFullPlayer] = useState(false);
  const [showQueue, setShowQueue] = useState(false);
  const [audioError, setAudioError] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [isOffline, setIsOffline] = useState(false);
  const [shareFeedback, setShareFeedback] = useState("");
  const [liveMessage, setLiveMessage] = useState("");

  const { user } = useAuth();
  const router = useRouter();
  const pathname = usePathname();

  // Latest active song id — async handlers compare against this so a
  // response for a previously played song can't overwrite current state.
  const activeSongIdRef = useRef(null);
  useEffect(() => {
    activeSongIdRef.current = song?.id ?? null;
  }, [song?.id]);

  // "Opening…" — a song is selected but its playable URL isn't ready yet.
  // "Buffering…" — the URL is set but the audio element is waiting on data.
  const isPreparing = !!song && audioSongId !== song.id;
  const isBusy = (isPreparing || isBuffering) && !audioError;

  const BusySpinner = ({ size = 16 }) => (
    <span
      aria-label="Loading"
      className="inline-block animate-spin rounded-full border-2 border-current border-t-transparent"
      style={{ width: size, height: size }}
    />
  );

  const playRef = useRef(false);
  // Active playback intent (true while playing or actively starting playback).
  // Cleared on deliberate pauses, sleep timer, end of queue, and OS/other-app
  // pauses so background surfaces never fight another app for audio focus.
  const wantsPlaybackRef = useRef(false);
  // Set when Player itself invokes audio.pause() so onPause can distinguish an
  // intentional stop from an OS audio-focus loss or headphone unplug.
  const expectingPauseRef = useRef(false);
  // Monotonic token incremented whenever playback is paused, stopped, or
  // reloaded so stale in-flight play() promises cannot overwrite newer state.
  const playAttemptTokenRef = useRef(0);
  const playAttemptInFlightRef = useRef(null);
  const pausedDuringLoadIdRef = useRef(null);
  const audioSongIdRef = useRef(null);
  const audioErrorRef = useRef(false);
  // Tracks an OS pause caused by unplugging headphones so plugging headphones
  // back in while visible can resume seamlessly without fighting other apps.
  const pausedByUnplugRef = useRef(false);
  const unplugSettledRef = useRef(false);
  const pendingUnplugPauseAtRef = useRef(0);
  const lastDeviceChangeAtRef = useRef(0);
  const deviceChangeTimerRef = useRef(null);
  const deviceSignatureRef = useRef(null);
  const loadIdRef = useRef(0);
  const isPlayingRef = useRef(false);
  const skipWhilePausedRef = useRef(false);
  const blobUrlRef = useRef(null);
  const publicUrlRef = useRef(null);
  const networkFallbackTriedRef = useRef(false);
  const errorCountRef = useRef(0);
  // Consecutive rejected play() attempts for the current source. Kept apart
  // from errorCountRef because onCanPlay resets that budget on every recovery,
  // which would otherwise let a play() that never succeeds retry forever.
  const playFailuresRef = useRef(0);
  const handlePlayFailureRef = useRef(null);
  // Songs that failed since the last manual pick — auto-advance skips them so
  // one broken track can't trap playback in a retry loop.
  const failedSongIdsRef = useRef(new Set());
  // Tracks already played in this shuffle pass, so "random" doesn't mean
  // "the same three songs on repeat".
  const shuffleHistoryRef = useRef(new Set());
  // Song id we auto-advanced to, so the song-change effect can tell an
  // automatic move apart from the user picking something new.
  const autoTargetRef = useRef(null);
  // Queue navigation preserves the shuffle pass, independently of whether
  // failed tracks should be retried after a user-initiated skip.
  const queueTargetRef = useRef(null);
  const loadedSourceRef = useRef(null);
  const handledSleepStopRef = useRef(sleepTimerStopSignal);
  const autoAdvanceTimerRef = useRef(null);
  const feedbackTimerRef = useRef(null);
  const lastPrevPressRef = useRef(0);
  const resumePositionRef = useRef(null);
  const lastPositionSaveRef = useRef(0);
  // One token per play attempt. Incrementing it starts a new play; recording
  // is idempotent per token, so pausing and resuming cannot double-count.
  const playSessionRef = useRef({ token: 0, recorded: -1 });
  const lastAudioTimeRef = useRef(0);
  const lastStatusReportRef = useRef(0);
  const handledTogglePlayRef = useRef(togglePlaySignal);
  const handledOpenPlayerRef = useRef(openPlayerSignal);
  const lastPlayRequestRef = useRef(playRequestId);
  const closeButtonRef = useRef(null);
  const modalRef = useRef(null);
  const lastFocusedRef = useRef(null);
  const historyPushedRef = useRef(false);
  const swipeStartRef = useRef(null);

  useEffect(() => {
    audioSongIdRef.current = audioSongId;
  }, [audioSongId]);

  useEffect(() => {
    audioErrorRef.current = audioError;
  }, [audioError]);

  useEffect(() => {
    isPlayingRef.current = isPlaying;
    reportPlayback({ isPlaying });
  }, [isPlaying]);

  // The hero needs the current track and its length even before the first
  // timeupdate lands (a restored session mounts paused at the saved position).
  useEffect(() => {
    reportPlayback({ songId: song?.id ?? null });
  }, [song?.id]);

  useEffect(() => {
    reportPlayback({ duration });
  }, [duration]);

  useEffect(() => {
    lastStatusReportRef.current = 0;
    reportPlayback({ currentTime: 0 });
  }, [song?.id]);

  const markNewPlay = useCallback(() => {
    playSessionRef.current.token += 1;
  }, []);

  const recordPlay = useCallback((songId) => {
    const session = playSessionRef.current;
    if (!songId || session.recorded === session.token) return;
    session.recorded = session.token;
    recordPlayStart(songId);
  }, [recordPlayStart]);

  // Every explicit selection starts a fresh play session, including picking
  // the current song again. Restores seed `activeSong` directly, so they keep
  // the original session and don't count as a second play after a reload.
  useEffect(() => {
    if (playRequestId === lastPlayRequestRef.current) return;
    lastPlayRequestRef.current = playRequestId;
    markNewPlay();
    lastAudioTimeRef.current = audioRef.current?.currentTime ?? 0;

    if (audioSongId === song?.id && audioRef.current && isPlayingRef.current) {
      // Same-source selection: the load effect won't restart the element, so
      // restart it here and count a real replay instead of silently extending
      // the current listen.
      audioRef.current.currentTime = 0;
      lastAudioTimeRef.current = 0;
      recordPlay(song.id);
    }
  }, [playRequestId, song?.id, audioSongId, markNewPlay, recordPlay]);

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(PLAYBACK_POSITION_KEY) || "null");
      if (!saved?.song?.id || !saved.song.song_path || !(saved.position > 5)) return;
      resumePositionRef.current = { songId: saved.song.id, position: saved.position };
      // Resuming the same listen after a reload is not a new play. Opening the
      // app always restores paused, even when the snapshot says audio was
      // running: the listener chooses when playback starts again.
      playSessionRef.current.recorded = playSessionRef.current.token;
      skipWhilePausedRef.current = true;
      restorePlayback(saved.song);
    } catch {
      localStorage.removeItem(PLAYBACK_POSITION_KEY);
    }
  }, [restorePlayback]);

  const savePlaybackPosition = useCallback(() => {
    if (!song || audioSongId !== song.id || !audioRef.current) return;
    // A restored session mounts paused at 0; saving now would delete the
    // stored position before onLoadedMetadata can seek to it.
    if (resumePositionRef.current) return;
    const position = audioRef.current.currentTime;
    const total = audioRef.current.duration;
    try {
      if (position < 5 || (Number.isFinite(total) && total - position < 5)) {
        localStorage.removeItem(PLAYBACK_POSITION_KEY);
        return;
      }
      localStorage.setItem(
        PLAYBACK_POSITION_KEY,
        JSON.stringify({
          song,
          position,
          playing: isPlayingRef.current,
          updatedAt: Date.now(),
        })
      );
    } catch {}
  }, [song, audioSongId]);

  useEffect(() => {
    if (!isPlaying) savePlaybackPosition();
  }, [isPlaying, savePlaybackPosition]);

  useEffect(() => () => savePlaybackPosition(), [savePlaybackPosition]);

  // Mobile browsers kill the tab without running React cleanup, so the resume
  // position has to be written on the way out too. `pagehide` covers bfcache
  // and mobile task kills; `beforeunload` covers desktop tab closes.
  useEffect(() => {
    const onPageHide = () => savePlaybackPosition();
    const onBeforeUnload = () => savePlaybackPosition();
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [savePlaybackPosition]);

  useEffect(() => {
    const timeout = setTimeout(() => setIsOffline(isSongDownloaded(song?.id)), 0);
    return () => clearTimeout(timeout);
  }, [song?.id]);

  const announce = useCallback((message, share = "") => {
    setLiveMessage(message);
    setShareFeedback(share);
    if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
    feedbackTimerRef.current = setTimeout(() => {
      setLiveMessage("");
      setShareFeedback("");
    }, 3000);
  }, []);

  useEffect(
    () => () => {
      if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
    },
    []
  );

  // --- Auto-advance on playback error ---
  const clearAutoAdvanceTimer = useCallback(() => {
    if (autoAdvanceTimerRef.current) {
      clearTimeout(autoAdvanceTimerRef.current);
      autoAdvanceTimerRef.current = null;
    }
  }, []);

  // Clear pending retry/auto-advance timers on unmount
  useEffect(() => {
    return () => {
      clearAutoAdvanceTimer();
    };
  }, [clearAutoAdvanceTimer]);

  // One place starts playback. A rejected play() is retried through the same
  // budget as media errors, so a stalled range request cannot silently leave the
  // player stopped mid-queue, while AbortError/NotAllowedError and active device
  // changes stay paused cleanly instead of fighting other apps or hardware.
  const attemptPlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const loadId = loadIdRef.current;
    if (!audio.paused) {
      playAttemptInFlightRef.current = null;
      playFailuresRef.current = 0;
      playRef.current = false;
      expectingPauseRef.current = false;
      wantsPlaybackRef.current = true;
      reportPlayback({ wantsPlayback: true });
      isPlayingRef.current = true;
      setIsPlaying(true);
      setIsBuffering(false);
      return;
    }
    if (
      playAttemptInFlightRef.current &&
      playAttemptInFlightRef.current.loadId === loadId &&
      playAttemptInFlightRef.current.token === playAttemptTokenRef.current
    ) {
      return;
    }
    const attemptToken = ++playAttemptTokenRef.current;
    playAttemptInFlightRef.current = { loadId, token: attemptToken };
    const promise = audio.play();
    if (!promise || typeof promise.then !== "function") {
      playAttemptInFlightRef.current = null;
      return;
    }
    promise
      .then(() => {
        if (
          playAttemptInFlightRef.current?.token === attemptToken &&
          playAttemptInFlightRef.current?.loadId === loadId
        ) {
          playAttemptInFlightRef.current = null;
        }
        if (loadId !== loadIdRef.current || attemptToken !== playAttemptTokenRef.current) return;
        if (audio.paused) return;
        playFailuresRef.current = 0;
        playRef.current = false;
        expectingPauseRef.current = false;
        wantsPlaybackRef.current = true;
        reportPlayback({ wantsPlayback: true });
        setIsPlaying(true);
        setIsBuffering(false);
      })
      .catch((error) => {
        if (
          playAttemptInFlightRef.current?.token === attemptToken &&
          playAttemptInFlightRef.current?.loadId === loadId
        ) {
          playAttemptInFlightRef.current = null;
        }
        // A newer load or pause owns the attempt now.
        if (loadId !== loadIdRef.current || attemptToken !== playAttemptTokenRef.current) return;
        // Playback was interrupted by pause(), unplug, or audio focus loss.
        // Do not retry or reload behind the scenes.
        if (error?.name === "AbortError") {
          if (errorCountRef.current > 0) return;
          playRef.current = false;
          isPlayingRef.current = false;
          wantsPlaybackRef.current = false;
          reportPlayback({ wantsPlayback: false });
          setIsPlaying(false);
          setIsBuffering(false);
          return;
        }
        // The browser refused playback (autoplay policy, or another app holds
        // the audio output). Stay paused rather than fight it or skip the queue.
        if (error?.name === "NotAllowedError") {
          playRef.current = false;
          isPlayingRef.current = false;
          wantsPlaybackRef.current = false;
          reportPlayback({ wantsPlayback: false });
          setIsPlaying(false);
          setIsBuffering(false);
          return;
        }
        // A media error already scheduled its own recovery; don't double up.
        if (errorCountRef.current > 0) return;
        if (!playRef.current) return;
        // Never reload/retry audio while headphones are mid-insertion/removal.
        if (Date.now() - lastDeviceChangeAtRef.current < DEVICE_SETTLE_MS) {
          playRef.current = false;
          isPlayingRef.current = false;
          wantsPlaybackRef.current = false;
          reportPlayback({ wantsPlayback: false });
          setIsPlaying(false);
          setIsBuffering(false);
          return;
        }
        handlePlayFailureRef.current?.();
      });
  }, []);

  // The Player unmounts when the active song is cleared; leaving a stale
  // "playing" snapshot behind would make the hero claim a track that is gone.
  useEffect(() => {
    return () => {
      reportPlayback({ isPlaying: false, wantsPlayback: false, currentTime: 0, duration: 0, songId: null });
    };
  }, []);

  // Sleep timer expired — stop playback and release media resources.
  useEffect(() => {
    if (sleepTimerStopSignal === handledSleepStopRef.current) return;
    handledSleepStopRef.current = sleepTimerStopSignal;

    playAttemptTokenRef.current += 1;
    playAttemptInFlightRef.current = null;
    pausedDuringLoadIdRef.current = null;
    playRef.current = false;
    isPlayingRef.current = false;
    wantsPlaybackRef.current = false;
    expectingPauseRef.current = true;
    pausedByUnplugRef.current = false;
    unplugSettledRef.current = false;
    pendingUnplugPauseAtRef.current = 0;
    reportPlayback({ wantsPlayback: false });
    setIsPlaying(false);
    setIsBuffering(false);
    clearAutoAdvanceTimer();

    if (audioRef.current) {
      audioRef.current.pause();
    }

    if (typeof navigator !== "undefined" && "mediaSession" in navigator) {
      navigator.mediaSession.playbackState = "none";
    }
  }, [sleepTimerStopSignal, clearAutoAdvanceTimer]);

  useEffect(() => {
    const target = queueTargetRef.current;
    const isQueueMove = target?.song === song && target?.songs === songs;
    queueTargetRef.current = null;
    if (!isQueueMove) shuffleHistoryRef.current.clear();
    // A fresh manual selection or queue starts a new pass, even for the same
    // song id. Next/Previous and automatic advancement keep the existing pass.
    if (song?.id) shuffleHistoryRef.current.add(song.id);
  }, [song, songs]);

  // Reset error count when the song changes
  useEffect(() => {
    // A manual pick starts a fresh failure cycle; an automatic move keeps the
    // list of dead tracks so auto-advance doesn't bounce back to them.
    const isAutoAdvance =
      autoTargetRef.current && autoTargetRef.current === song?.id;
    autoTargetRef.current = null;
    if (!isAutoAdvance) {
      failedSongIdsRef.current.clear();
    }
    if (resumePositionRef.current && resumePositionRef.current.songId !== song?.id) {
      resumePositionRef.current = null;
    }

    errorCountRef.current = 0;
    playFailuresRef.current = 0;
    networkFallbackTriedRef.current = false;
    publicUrlRef.current = null;
    setIsBuffering(false);
    lastPrevPressRef.current = 0;
    clearAutoAdvanceTimer();
  }, [song?.id, clearAutoAdvanceTimer]);

  useEffect(() => {
    setIsLiked(false);
    if (!user || !song) return;
    const songId = song.id;
    apiFetch(`/api/data/saved_songs?song_id=${songId}`)
      .then((data) => {
        if (activeSongIdRef.current === songId) setIsLiked(Array.isArray(data) && data.length > 0);
      })
      .catch((error) => console.error("Unable to check saved song:", error));
  }, [user, song]);

  const toggleLike = async () => {
    if (!song) return;
    if (!user) {
      router.push(`/auth?redirectTo=${encodeURIComponent(pathname)}`);
      return;
    }
    if (isLikePending) return;

    const songId = song.id;
    const next = !isLiked;
    // Optimistic: the heart reacts instantly, and reverts if the request fails.
    setIsLiked(next);
    setIsLikePending(true);
    try {
      if (next) {
        await apiFetch("/api/data/saved_songs", {
          method: "POST",
          body: JSON.stringify({ song_id: songId }),
        });
      } else {
        // Filters must live in the query string: the data API ignores
        // DELETE bodies, so a filterless call would wipe every saved song.
        await apiFetch(`/api/data/saved_songs?song_id=${songId}`, { method: "DELETE" });
      }
    } catch (error) {
      console.error("Unable to update saved song:", error);
      if (activeSongIdRef.current === songId) setIsLiked(!next);
    } finally {
      setIsLikePending(false);
    }
  };

  const handleShare = async (e) => {
    e?.stopPropagation?.();
    if (!song) return;
    try {
      const { shareSong } = await import("@/lib/share");
      const result = await shareSong(song);
      if (result === "copied") {
        announce("Link copied to clipboard.", "copied");
      } else if (result === "failed") {
        announce("Sharing failed. Copy the link from your address bar.", "failed");
      }
    } catch (error) {
      console.error("Unable to share song:", error);
      announce("Sharing failed. Copy the link from your address bar.", "failed");
    }
  };

  const openFullPlayer = useCallback(() => {
    lastFocusedRef.current = document.activeElement;
    setShowFullPlayer(true);
  }, []);

  // One close path: the button, Escape and swipe all land here, and the extra
  // history entry is only popped if this player actually pushed it.
  const closeFullPlayer = useCallback(() => {
    setShowFullPlayer(false);
    if (historyPushedRef.current) {
      historyPushedRef.current = false;
      window.history.back();
    }
  }, []);

  // Mobile back button closes full-screen player instead of leaving the app
  useEffect(() => {
    if (!showFullPlayer) return;

    window.history.pushState({ player: true }, "", window.location.href);
    historyPushedRef.current = true;

    const handlePopState = () => {
      historyPushedRef.current = false;
      setShowFullPlayer(false);
    };

    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [showFullPlayer]);

  // The overlay is a modal: the page behind it must not scroll, take focus or
  // answer clicks, and focus returns to whatever opened it.
  useEffect(() => {
    if (!showFullPlayer) return;

    const shell = document.getElementById("app-shell");
    const nav = document.getElementById("bottom-nav");
    const scroller = document.getElementById("app-scroll");
    const previousOverflow = scroller?.style.overflow ?? "";
    if (shell) shell.inert = true;
    if (nav) nav.inert = true;
    if (scroller) scroller.style.overflow = "hidden";
    closeButtonRef.current?.focus();

    return () => {
      if (shell) shell.inert = false;
      if (nav) nav.inert = false;
      if (scroller) scroller.style.overflow = previousOverflow;
      const target = lastFocusedRef.current;
      if (target && document.contains(target)) target.focus?.();
    };
  }, [showFullPlayer]);

  useEffect(() => {
    if (!audioRef.current) return;

    if (isPlaying) {
      attemptPlay();
    } else if (!audioRef.current.paused) {
      audioRef.current.pause();
    }
  }, [isPlaying, attemptPlay]);

  useEffect(() => {
    if (!audioRef.current) return;
    audioRef.current.volume = volume;
    audioRef.current.muted = isMuted;
  }, [volume, isMuted]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.playbackRate = playbackRate;
  }, [playbackRate, audioUrl]);

  const syncMediaPosition = useCallback(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    const audio = audioRef.current;
    if (!audio || !Number.isFinite(audio.duration) || audio.duration <= 0) return;
    try {
      navigator.mediaSession.setPositionState({
        duration: audio.duration,
        playbackRate: audio.playbackRate || 1,
        position: Math.min(audio.currentTime, audio.duration),
      });
    } catch {}
  }, []);

  const seekBy = useCallback((delta) => {
    const audio = audioRef.current;
    if (!audio || !Number.isFinite(audio.duration)) return;
    audio.currentTime = Math.min(
      Math.max(0, audio.currentTime + delta),
      audio.duration
    );
    syncMediaPosition();
  }, [syncMediaPosition]);

  const handleSeek = useCallback((time) => {
    if (!audioRef.current) return;
    audioRef.current.currentTime = time;
    syncMediaPosition();
  }, [syncMediaPosition]);

  const selectNextSong = useCallback(
    (skipIds) =>
      pickNextSong({
        songs,
        currentId: song?.id,
        isShuffle,
        repeatMode,
        skipIds,
        playedIds: shuffleHistoryRef.current,
      }),
    [songs, song?.id, isShuffle, repeatMode]
  );

  const onPlayNext = useCallback(() => {
    const nextSong = selectNextSong();
    if (!nextSong) return;
    // Repeat-all can wrap onto the current track; reselecting the same song
    // wouldn't retrigger the load effect, so restart the element directly.
    if (nextSong.id === song?.id) {
      if (audioRef.current) audioRef.current.currentTime = 0;
      markNewPlay();
      lastAudioTimeRef.current = 0;
      if (audioRef.current && isPlayingRef.current) {
        recordPlay(song?.id);
        attemptPlay();
      }
      return;
    }
    skipWhilePausedRef.current = !isPlayingRef.current;
    queueTargetRef.current = { song: nextSong, songs };
    onSongSelect(nextSong, songs);
  }, [selectNextSong, songs, onSongSelect, song?.id, markNewPlay, recordPlay, attemptPlay]);

  // Auto-advance (track ended or unplayable): always resume playback, and
  // keep moving past tracks that fail so one dead URL can't stall the queue.
  const advanceToNext = useCallback(
    ({ reason }) => {
      if (!song) return;

      if (reason === "error") failedSongIdsRef.current.add(song.id);
      const nextSong = selectNextSong(failedSongIdsRef.current);

      if (!nextSong) {
        // End of the queue (or everything in it failed). Stop instead of
        // looping forever; a manual pick or retry starts a fresh cycle.
        failedSongIdsRef.current.clear();
        isPlayingRef.current = false;
        wantsPlaybackRef.current = false;
        reportPlayback({ wantsPlayback: false });
        setIsPlaying(false);
        setIsBuffering(false);
        return;
      }

      // Same-song wrap (single-track repeat-all): restart without a reselect.
      if (nextSong.id === song.id) {
        if (audioRef.current) {
          audioRef.current.currentTime = 0;
          markNewPlay();
          lastAudioTimeRef.current = 0;
          recordPlay(song.id);
          attemptPlay();
        }
        return;
      }

      autoTargetRef.current = nextSong.id;
      queueTargetRef.current = { song: nextSong, songs };
      skipWhilePausedRef.current = false;
      onSongSelect(nextSong, songs);
    },
    [song, selectNextSong, songs, onSongSelect, markNewPlay, recordPlay, attemptPlay]
  );

  const advanceToNextRef = useRef(null);
  useEffect(() => {
    advanceToNextRef.current = advanceToNext;
  }, [advanceToNext]);

  const onPlayPrevious = useCallback(() => {
    if (!song) return;

    const now = Date.now();
    const isDoublePress = now - lastPrevPressRef.current < PREV_DOUBLE_PRESS_WINDOW;
    lastPrevPressRef.current = now;

    // First press restarts the current song; a second press within the
    // window skips to the previous track.
    if (!isDoublePress) {
      if (audioRef.current) {
        audioRef.current.currentTime = 0;
        markNewPlay();
        lastAudioTimeRef.current = 0;
        if (isPlayingRef.current) recordPlay(song.id);
      }
      return;
    }

    lastPrevPressRef.current = 0;
    if (songs.length === 0) return;
    const index = songs.findIndex((s) => s.id === song.id);
    if (index <= 0 && repeatMode !== "all") {
      if (audioRef.current) {
        audioRef.current.currentTime = 0;
        markNewPlay();
        lastAudioTimeRef.current = 0;
        if (isPlayingRef.current) recordPlay(song.id);
      }
      return;
    }
    skipWhilePausedRef.current = !isPlayingRef.current;
    const prevIndex = index <= 0 ? songs.length - 1 : index - 1;
    if (songs[prevIndex].id !== song.id) {
      queueTargetRef.current = { song: songs[prevIndex], songs };
    }
    onSongSelect(songs[prevIndex], songs);
  }, [song, songs, onSongSelect, repeatMode, markNewPlay, recordPlay]);


  const setPlayState = useCallback((playing) => {
    pausedByUnplugRef.current = false;
    unplugSettledRef.current = false;
    pendingUnplugPauseAtRef.current = 0;
    pausedDuringLoadIdRef.current = playing ? null : loadIdRef.current;
    playRef.current = playing;
    isPlayingRef.current = playing;
    wantsPlaybackRef.current = playing;
    reportPlayback({ wantsPlayback: playing });
    // An explicit command starts a fresh retry budget for the current source.
    playFailuresRef.current = 0;
    if (!playing) {
      expectingPauseRef.current = true;
      playAttemptTokenRef.current += 1;
      playAttemptInFlightRef.current = null;
      clearAutoAdvanceTimer();
      audioRef.current?.pause();
    } else {
      expectingPauseRef.current = false;
    }
    setIsPlaying(playing);
  }, [clearAutoAdvanceTimer]);

  const togglePlay = useCallback(() => {
    setPlayState(!isPlayingRef.current);
  }, [setPlayState]);

  // Commands from the home hero. The initial value is already recorded in the
  // refs above, so only a later bump triggers an action.
  useEffect(() => {
    if (togglePlaySignal === handledTogglePlayRef.current) return;
    handledTogglePlayRef.current = togglePlaySignal;
    togglePlay();
  }, [togglePlaySignal, togglePlay]);

  useEffect(() => {
    if (openPlayerSignal === handledOpenPlayerRef.current) return;
    handledOpenPlayerRef.current = openPlayerSignal;
    openFullPlayer();
  }, [openPlayerSignal, openFullPlayer]);

  const toggleMute = useCallback(() => {
    setIsMuted((prev) => !prev);
  }, [setIsMuted]);

  const cycleRepeat = useCallback(() => {
    setRepeatMode((prev) => {
      const index = REPEAT_ORDER.indexOf(prev);
      return REPEAT_ORDER[(index + 1) % REPEAT_ORDER.length];
    });
  }, [setRepeatMode]);

  const cyclePlaybackRate = useCallback(() => {
    setPlaybackRate((prev) => {
      const index = PLAYBACK_RATES.indexOf(prev);
      return PLAYBACK_RATES[(index + 1) % PLAYBACK_RATES.length];
    });
  }, []);

  // Shortcuts and the Tab trap live in one handler so the modal can't leak
  // focus to the inert page behind it.
  useEffect(() => {
    if (!showFullPlayer) return;

    const onKeyDown = (event) => {
      if (event.key === "Tab") {
        const focusable = Array.from(
          modalRef.current?.querySelectorAll(
            'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
          ) || []
        ).filter((el) => el.offsetParent !== null);
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement;
        if (event.shiftKey && (active === first || !modalRef.current?.contains(active))) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && active === last) {
          event.preventDefault();
          first.focus();
        }
        return;
      }

      const target = event.target;
      const isTyping =
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
      if (isTyping || event.metaKey || event.ctrlKey || event.altKey) return;

      switch (event.key) {
        case " ":
          // Space on a focused button belongs to that button.
          if (target instanceof HTMLElement && target.tagName === "BUTTON") return;
          event.preventDefault();
          togglePlay();
          break;
        case "k":
        case "K":
          event.preventDefault();
          togglePlay();
          break;
        case "ArrowRight":
          event.preventDefault();
          if (event.shiftKey) onPlayNext();
          else seekBy(SEEK_STEP);
          break;
        case "ArrowLeft":
          event.preventDefault();
          if (event.shiftKey) onPlayPrevious();
          else seekBy(-SEEK_STEP);
          break;
        case "m":
        case "M":
          toggleMute();
          break;
        case "q":
        case "Q":
          setShowQueue((prev) => !prev);
          break;
        case "Escape":
          closeFullPlayer();
          break;
        default:
          break;
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showFullPlayer, togglePlay, onPlayNext, onPlayPrevious, seekBy, toggleMute, closeFullPlayer]);

  const onGrabberDown = (event) => {
    if (event.pointerType === "mouse") return;
    swipeStartRef.current = event.clientY;
  };

  const onGrabberUp = (event) => {
    const start = swipeStartRef.current;
    swipeStartRef.current = null;
    if (start == null) return;
    if (event.clientY - start > SWIPE_CLOSE_DISTANCE) closeFullPlayer();
  };

  // A play() that rejects is usually a stalled range request or a brief fight
  // for the audio output. Reload a few times with backoff before letting the
  // queue move on, so one bad moment doesn't drop a perfectly good song.
  const handlePlayFailure = useCallback(() => {
    if (!playRef.current) return;
    clearAutoAdvanceTimer();
    playFailuresRef.current += 1;
    isPlayingRef.current = false;
    setIsPlaying(false);
    setIsBuffering(true);
    const loadId = loadIdRef.current;
    const songId = song?.id;
    const isCurrent = () =>
      loadId === loadIdRef.current && songId === activeSongIdRef.current;

    if (playFailuresRef.current <= MAX_AUTO_RETRIES) {
      const delay =
        PLAY_RETRY_DELAYS[Math.min(playFailuresRef.current - 1, PLAY_RETRY_DELAYS.length - 1)];
      autoAdvanceTimerRef.current = setTimeout(() => {
        if (!isCurrent()) return;
        autoAdvanceTimerRef.current = null;
        if (!playRef.current) return;
        if (audioRef.current) {
          loadIdRef.current += 1;
          playAttemptInFlightRef.current = null;
          audioRef.current.load();
        }
      }, delay);
    } else {
      autoAdvanceTimerRef.current = setTimeout(() => {
        if (!isCurrent()) return;
        autoAdvanceTimerRef.current = null;
        if (!playRef.current) return;
        playFailuresRef.current = 0;
        advanceToNext({ reason: "error" });
      }, AUTO_ADVANCE_DELAY);
    }
  }, [clearAutoAdvanceTimer, advanceToNext, song?.id]);

  const handlePlaybackError = useCallback(() => {
    clearAutoAdvanceTimer();
    errorCountRef.current += 1;
    const loadId = loadIdRef.current;
    const songId = song?.id;
    const isCurrent = () =>
      loadId === loadIdRef.current && songId === activeSongIdRef.current;

    if (errorCountRef.current <= MAX_AUTO_RETRIES) {
      // Reload without losing the intent captured before the error. A later
      // pause/stop cancels this timer and clears that intent.
      autoAdvanceTimerRef.current = setTimeout(() => {
        if (!isCurrent()) return;
        autoAdvanceTimerRef.current = null;
        if (audioRef.current && errorCountRef.current <= MAX_AUTO_RETRIES) {
          loadIdRef.current += 1;
          playAttemptInFlightRef.current = null;
          audioRef.current.load();
        }
      }, 800);
    } else {
      // Still failing: only advance if playback is still wanted.
      autoAdvanceTimerRef.current = setTimeout(() => {
        if (!isCurrent()) return;
        autoAdvanceTimerRef.current = null;
        if (!playRef.current) return;
        errorCountRef.current = 0;
        advanceToNext({ reason: "error" });
      }, AUTO_ADVANCE_DELAY);
    }
  }, [clearAutoAdvanceTimer, advanceToNext, song?.id]);

  // attemptPlay runs from async callbacks, so it reaches the failure handler
  // through a ref instead of closing over the latest render.
  useEffect(() => {
    handlePlayFailureRef.current = handlePlayFailure;
  }, [handlePlayFailure]);

  useEffect(() => {
    if (typeof window === "undefined" || !("mediaSession" in navigator) || !song) return;

    const generated = getSongArtwork(song.title);
    navigator.mediaSession.metadata = new MediaMetadata({
      title: song.title,
      artist: song.author,
      album: "Luumbo",
      // The OS control bar uses a white tile to match the app theme. The
      // generated per-song initial keeps tracks distinguishable without the
      // old navy/violet gradient.
      artwork: generated
        ? [{ src: generated, sizes: "512x512", type: "image/png" }]
        : [{ src: "/icons/icon-512x512.png", sizes: "512x512", type: "image/png" }],
    });

    navigator.mediaSession.setActionHandler("play", () => setPlayState(true));
    navigator.mediaSession.setActionHandler("pause", () => setPlayState(false));
    navigator.mediaSession.setActionHandler("stop", () => setPlayState(false));
    navigator.mediaSession.setActionHandler("previoustrack", onPlayPrevious);
    navigator.mediaSession.setActionHandler("nexttrack", onPlayNext);
    navigator.mediaSession.setActionHandler("seekbackward", (details) =>
      seekBy(-(details?.seekOffset || SEEK_STEP))
    );
    navigator.mediaSession.setActionHandler("seekforward", (details) =>
      seekBy(details?.seekOffset || SEEK_STEP)
    );
    navigator.mediaSession.setActionHandler("seekto", (details) => {
      if (typeof details?.seekTime === "number") handleSeek(details.seekTime);
    });
    syncMediaPosition();

    return () => {
      for (const action of [
        "play",
        "pause",
        "stop",
        "previoustrack",
        "nexttrack",
        "seekbackward",
        "seekforward",
        "seekto",
      ]) {
        navigator.mediaSession.setActionHandler(action, null);
      }
    };
  }, [song, setPlayState, onPlayNext, onPlayPrevious, seekBy, handleSeek, syncMediaPosition]);

  useEffect(() => {
    if (typeof window === "undefined" || !("mediaSession" in navigator) || !song) return;
    navigator.mediaSession.playbackState = isPlaying ? "playing" : "paused";
    syncMediaPosition();
  }, [song, isPlaying, syncMediaPosition]);

  // The browser can pause and resume the element while the tab is in the
  // background (audio focus, headset changes) and not every event reaches
  // React in time. Re-read the element's real state whenever the page comes
  // back, so the bar, the hero and the lock screen never disagree with it.
  // Also clear any pending unplug-resume intent if the user leaves the app
  // while already paused, so plugging headphones in later for another app
  // never steals audio focus.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const syncFromElement = () => {
      const audio = audioRef.current;
      if (!audio) return;
      // A pending play() owns the state right now; don't cancel it.
      if (playRef.current || playAttemptInFlightRef.current) return;
      const paused = audio.paused;
      isPlayingRef.current = !paused;
      setIsPlaying(!paused);
      if (typeof navigator !== "undefined" && "mediaSession" in navigator) {
        navigator.mediaSession.playbackState = paused ? "paused" : "playing";
      }
    };
    const onVisibility = () => {
      if (document.visibilityState !== "visible") {
        syncFromElement();
        if (audioRef.current?.paused) {
          pausedByUnplugRef.current = false;
          unplugSettledRef.current = false;
          pendingUnplugPauseAtRef.current = 0;
        }
      }
    };
    window.addEventListener("focus", syncFromElement);
    window.addEventListener("pageshow", syncFromElement);
    // Tests (and non-DOM environments) may not define document at all, or may
    // stub it without event methods.
    const hasDocumentEvents =
      typeof document !== "undefined" && typeof document.addEventListener === "function";
    if (hasDocumentEvents) {
      document.addEventListener("visibilitychange", onVisibility);
    }
    return () => {
      window.removeEventListener("focus", syncFromElement);
      window.removeEventListener("pageshow", syncFromElement);
      if (hasDocumentEvents) {
        document.removeEventListener("visibilitychange", onVisibility);
      }
    };
  }, []);

  // Resume cleanly after an earphone unplug once earphones are plugged back in.
  // Debounces rapid jack insertion/removal bounces so we never play into a
  // half-seated plug, never play out of speakers when unplugging, and never
  // resume in the background or steal audio from another app.
  useEffect(() => {
    if (typeof navigator === "undefined" || !navigator.mediaDevices) return;
    const mediaDevices = navigator.mediaDevices;
    if (typeof mediaDevices.addEventListener !== "function") return;

    let cancelled = false;

    const clearDeviceTimer = () => {
      if (deviceChangeTimerRef.current) {
        clearTimeout(deviceChangeTimerRef.current);
        deviceChangeTimerRef.current = null;
      }
    };

    const readOutputSignature = async () => {
      if (typeof mediaDevices.enumerateDevices !== "function") return null;
      try {
        const devices = await mediaDevices.enumerateDevices();
        if (!Array.isArray(devices)) return null;
        return devices
          .filter((d) => d?.kind === "audiooutput")
          .map((d) => `${d.deviceId || ""}:${d.groupId || ""}`)
          .sort();
      } catch {
        return null;
      }
    };

    readOutputSignature().then((sig) => {
      if (!cancelled && sig) deviceSignatureRef.current = sig;
    });

    const handleSettledDeviceChange = async () => {
      deviceChangeTimerRef.current = null;
      if (cancelled) return;

      const prevSig = deviceSignatureRef.current;
      const nextSig = await readOutputSignature();
      if (cancelled) return;
      if (nextSig) deviceSignatureRef.current = nextSig;

      // The first settled devicechange cluster after an unplug pause is the
      // unplug itself completing — stay silent so audio never leaks to speakers.
      if (pausedByUnplugRef.current && !unplugSettledRef.current) {
        unplugSettledRef.current = true;
        return;
      }

      if (!pausedByUnplugRef.current || !unplugSettledRef.current) return;

      const audio = audioRef.current;
      if (!audio || !audio.paused) return;
      if (audioSongIdRef.current !== activeSongIdRef.current) return;
      if (audioErrorRef.current) return;

      const isVisible =
        typeof document === "undefined" || document.visibilityState === "visible";
      if (!isVisible) return;

      if (prevSig && nextSig) {
        const prevSet = new Set(prevSig);
        const nextSet = new Set(nextSig);
        const added = nextSig.some((id) => !prevSet.has(id));
        const removed = prevSig.some((id) => !nextSet.has(id));
        if (removed && !added) return;
      }

      pausedByUnplugRef.current = false;
      unplugSettledRef.current = false;
      pendingUnplugPauseAtRef.current = 0;
      setPlayState(true);
    };

    const onDeviceChange = () => {
      const now = Date.now();
      lastDeviceChangeAtRef.current = now;

      if (
        pendingUnplugPauseAtRef.current > 0 &&
        now - pendingUnplugPauseAtRef.current <= DEVICE_PAUSE_CORRELATION_MS
      ) {
        pausedByUnplugRef.current = true;
        unplugSettledRef.current = false;
        pendingUnplugPauseAtRef.current = 0;
      }

      clearDeviceTimer();
      deviceChangeTimerRef.current = setTimeout(handleSettledDeviceChange, DEVICE_SETTLE_MS);
    };

    mediaDevices.addEventListener("devicechange", onDeviceChange);
    return () => {
      cancelled = true;
      clearDeviceTimer();
      mediaDevices.removeEventListener("devicechange", onDeviceChange);
    };
  }, [setPlayState]);

  useEffect(() => {
    if (!song) return;

    const publicUrl = getAudioPublicUrl(song.song_path);
    const loaded = loadedSourceRef.current;
    if (publicUrl && loaded?.songId === song.id && loaded.publicUrl === publicUrl) {
      // A fetched copy of the restored/current song is a selection, not a new
      // source. Keep metadata and buffering intact; the URL effect won't run.
      const shouldPlay = !skipWhilePausedRef.current;
      skipWhilePausedRef.current = false;
      setPlayState(shouldPlay);
      return;
    }

    const loadId = ++loadIdRef.current;
    playAttemptInFlightRef.current = null;
    loadedSourceRef.current = null;
    pausedByUnplugRef.current = false;
    unplugSettledRef.current = false;
    pendingUnplugPauseAtRef.current = 0;
    let cancelled = false;

    const loadAudio = async () => {
      setAudioError(false);
      setDuration(0);
      setIsBuffering(true);
      const loadingSongId = song.id;

      try {
        if (!publicUrl) {
          // No playable source (missing file/URL): fail fast so auto-advance
          // can move on instead of leaving the player stuck buffering.
          throw new Error("Song has no playable audio URL");
        }
        publicUrlRef.current = publicUrl;

        // Only explicit downloads fill the cache; streaming used to fetch the
        // whole file a second time just to store a copy nobody asked for.
        const cachedUrl = await getCachedAudioUrl(publicUrl);
        if (cancelled || loadId !== loadIdRef.current) {
          if (cachedUrl) URL.revokeObjectURL(cachedUrl);
          return;
        }

        if (blobUrlRef.current) {
          URL.revokeObjectURL(blobUrlRef.current);
          blobUrlRef.current = null;
        }

        if (cachedUrl) {
          blobUrlRef.current = cachedUrl;
          setAudioUrl(cachedUrl);
        } else {
          setAudioUrl(publicUrl);
        }
        setAudioSongId(loadingSongId);
        loadedSourceRef.current = { songId: loadingSongId, publicUrl };

        const shouldPlay =
          !skipWhilePausedRef.current && pausedDuringLoadIdRef.current !== loadId;
        skipWhilePausedRef.current = false;
        if (pausedDuringLoadIdRef.current === loadId) {
          pausedDuringLoadIdRef.current = null;
        }
        playRef.current = shouldPlay;
        wantsPlaybackRef.current = shouldPlay;
        reportPlayback({ wantsPlayback: shouldPlay });
      } catch (error) {
        console.error("Unable to load audio:", error);
        if (!cancelled && loadId === loadIdRef.current) {
          playRef.current = false;
          wantsPlaybackRef.current = false;
          reportPlayback({ wantsPlayback: false });
          setAudioError(true);
          setIsBuffering(false);
          // Unloadable song (missing file/URL or cache failure): skip straight
          // ahead instead of retrying a source that will never play.
          autoAdvanceTimerRef.current = setTimeout(() => {
            autoAdvanceTimerRef.current = null;
            advanceToNextRef.current?.({ reason: "error" });
          }, AUTO_ADVANCE_DELAY);
        }
      }
    };

    loadAudio();

    return () => {
      cancelled = true;
    };
  }, [song, setPlayState]);

  // Eager attempt to play as soon as the audio URL is set
  useEffect(() => {
    if (!audioUrl || !audioRef.current || !playRef.current) return;
    attemptPlay();
  }, [audioUrl, attemptPlay]);

  const retryPlayback = () => {
    if (!song) return;
    setIsBuffering(true);
    // A manual retry starts a fresh cycle: forget which tracks were skipped.
    failedSongIdsRef.current.clear();
    // A manual retry also heals a bad cached copy: drop it and stream fresh.
    if (audioUrl?.startsWith("blob:") && publicUrlRef.current && !networkFallbackTriedRef.current) {
      networkFallbackTriedRef.current = true;
      const networkUrl = publicUrlRef.current;
      const loadId = loadIdRef.current;
      evictCachedAudio(networkUrl).finally(() => {
        // An eviction can outlive the track it was started for. Bumping the
        // load id and restoring a URL here would cancel the new track's load.
        if (loadId !== loadIdRef.current) return;
        if (blobUrlRef.current) {
          URL.revokeObjectURL(blobUrlRef.current);
          blobUrlRef.current = null;
        }
        loadIdRef.current += 1;
        setAudioError(false);
        errorCountRef.current = 0;
        playFailuresRef.current = 0;
        clearAutoAdvanceTimer();
        playRef.current = true;
        setAudioUrl(networkUrl);
      });
      return;
    }
    loadIdRef.current += 1;
    playAttemptInFlightRef.current = null;
    setAudioError(false);
    errorCountRef.current = 0;
    playFailuresRef.current = 0;
    clearAutoAdvanceTimer();
    playRef.current = true;
    if (audioRef.current) {
      audioRef.current.load();
      attemptPlay();
    }
  };

  const RepeatIcon = repeatMode === "one" ? Repeat1 : Repeat;
  const repeatActive = repeatMode !== "off";

  const playbackStatus = audioError
    ? errorCountRef.current > MAX_AUTO_RETRIES
      ? "Playback failed. Skipping to the next track."
      : "Playback failed. Activate retry to try again."
    : isBusy
      ? isPreparing
        ? "Opening…"
        : "Buffering…"
      : "";

  return (
    <>
      {/* Audio element lives outside the conditional UI below so no render-time
          condition (page switch, loading flicker) can ever unmount it and kill
          playback. The UI shell renders as soon as a song is picked so the
          user sees Opening/Buffering states instead of a dead gap. */}
      <audio
        ref={audioRef}
        src={audioUrl || undefined}
        preload="auto"
        playsInline
        loop={repeatMode === "one"}
        onPlay={() => {
          expectingPauseRef.current = false;
          pausedByUnplugRef.current = false;
          unplugSettledRef.current = false;
          pendingUnplugPauseAtRef.current = 0;
          isPlayingRef.current = true;
          wantsPlaybackRef.current = true;
          reportPlayback({ wantsPlayback: true });
          setIsPlaying(true);
          if (typeof navigator !== "undefined" && "mediaSession" in navigator) {
            navigator.mediaSession.playbackState = "playing";
          }
        }}
        onPause={() => {
          const now = Date.now();
          const wasIntentionalPause = expectingPauseRef.current || !wantsPlaybackRef.current;
          expectingPauseRef.current = false;

          // Cancel any in-flight play attempt and pending reload/retry timer so
          // a pause from an unplug or another app never fires audio afterward.
          playAttemptTokenRef.current += 1;
          playAttemptInFlightRef.current = null;
          playRef.current = false;
          clearAutoAdvanceTimer();
          isPlayingRef.current = false;
          setIsPlaying(false);
          setIsBuffering(false);
          if (typeof navigator !== "undefined" && "mediaSession" in navigator) {
            navigator.mediaSession.playbackState = "paused";
          }

          if (wasIntentionalPause) {
            pausedByUnplugRef.current = false;
            unplugSettledRef.current = false;
            pendingUnplugPauseAtRef.current = 0;
            wantsPlaybackRef.current = false;
            reportPlayback({ wantsPlayback: false });
            return;
          }

          // The element paused itself: either headphones were unplugged (correlated
          // with a devicechange event) or another app took audio focus. Only an
          // unplug can auto-resume later when headphones are plugged back in;
          // another app's pause must stay silent.
          if (now - lastDeviceChangeAtRef.current <= DEVICE_PAUSE_CORRELATION_MS) {
            pausedByUnplugRef.current = true;
            unplugSettledRef.current = !deviceChangeTimerRef.current;
            pendingUnplugPauseAtRef.current = 0;
          } else {
            pausedByUnplugRef.current = false;
            unplugSettledRef.current = false;
            pendingUnplugPauseAtRef.current = now;
          }
          wantsPlaybackRef.current = false;
          reportPlayback({ wantsPlayback: false });
        }}
        onTimeUpdate={() => {
          const audio = audioRef.current;
          if (audio) {
            const current = audio.currentTime;
            const previous = lastAudioTimeRef.current;
            // With `loop`, repeat-one wraps without an `ended` event. A jump
            // from the end back to the start is a new listen, not a resume.
            if (
              repeatMode === "one" &&
              previous > 0 &&
              current < previous - 1 &&
              (!Number.isFinite(audio.duration) || previous >= audio.duration - 3)
            ) {
              markNewPlay();
              recordPlay(song?.id);
            }
            lastAudioTimeRef.current = current;
          }
          const now = Date.now();
          if (now - lastStatusReportRef.current > 1000 && audioRef.current) {
            lastStatusReportRef.current = now;
            reportPlayback({
              currentTime: audioRef.current.currentTime,
              duration: Number.isFinite(audioRef.current.duration) ? audioRef.current.duration : 0,
            });
          }
          if (now - lastPositionSaveRef.current > 5000) {
            lastPositionSaveRef.current = now;
            savePlaybackPosition();
            syncMediaPosition();
          }
        }}
        onWaiting={() => setIsBuffering(true)}
        onPlaying={() => {
          if (audioSongId !== song?.id) return;
          setIsBuffering(false);
          recordPlay(song?.id);
        }}
        onCanPlay={() => {
          if (audioSongId !== song?.id || activeSongIdRef.current !== song?.id) return;
          setIsBuffering(false);
          setAudioError(false);
          errorCountRef.current = 0;
          clearAutoAdvanceTimer();
          // Keep playRef set until the attempt actually resolves: clearing it
          // here is what used to leave the player silently stopped when the
          // first play() after a recovery was rejected.
          if (playRef.current) attemptPlay();
        }}
        onLoadedMetadata={() => {
          const resume = resumePositionRef.current;
          resumePositionRef.current = null;
          if (audioRef.current && Number.isFinite(audioRef.current.duration)) {
            const total = audioRef.current.duration;
            setDuration(total);
            audioRef.current.playbackRate = playbackRate;
            if (resume && resume.songId === audioSongId && resume.position < total - 5) {
              audioRef.current.currentTime = resume.position;
            }
            lastAudioTimeRef.current = audioRef.current.currentTime;
            reportPlayback({
              currentTime: audioRef.current.currentTime,
              duration: total,
              songId: audioSongId,
            });
            syncMediaPosition();
          }
        }}
        onRateChange={syncMediaPosition}
        onError={() => {
          // An error from the previous source can arrive while the replacement
          // is still loading; reacting to it would cancel the new load.
          if (audioSongId !== song?.id || activeSongIdRef.current !== song?.id) return;
          playAttemptInFlightRef.current = null;
          const mediaError = audioRef.current?.error;
          console.error("Playback error:", {
            songId: song?.id,
            title: song?.title,
            src: audioUrl?.startsWith("blob:") ? "(offline cached copy)" : audioUrl,
            code: mediaError?.code,
          });
          // If the offline cached copy is unplayable, evict it once and fall
          // back to streaming the network URL instead of failing every retry.
          if (audioUrl?.startsWith("blob:") && publicUrlRef.current && !networkFallbackTriedRef.current) {
            networkFallbackTriedRef.current = true;
            setIsBuffering(true);
            const networkUrl = publicUrlRef.current;
            const loadId = loadIdRef.current;
            evictCachedAudio(networkUrl).finally(() => {
              // Advancing to another track mid-eviction revokes the new blob
              // and restores a null URL here, since publicUrlRef is cleared on
              // the song change.
              if (loadId !== loadIdRef.current) return;
              if (blobUrlRef.current) {
                URL.revokeObjectURL(blobUrlRef.current);
                blobUrlRef.current = null;
              }
              playRef.current = true;
              setAudioError(false);
              setAudioUrl(networkUrl);
            });
            return;
          }
          playRef.current = playRef.current || isPlayingRef.current;
          isPlayingRef.current = false;
          setIsPlaying(false);
          setIsBuffering(false);
          setAudioError(true);
          handlePlaybackError();
        }}
        onEnded={() => {
          playAttemptTokenRef.current += 1;
          playAttemptInFlightRef.current = null;
          playRef.current = false;
          isPlayingRef.current = false;
          wantsPlaybackRef.current = false;
          pausedByUnplugRef.current = false;
          unplugSettledRef.current = false;
          pendingUnplugPauseAtRef.current = 0;
          reportPlayback({ wantsPlayback: false });
          try { localStorage.removeItem(PLAYBACK_POSITION_KEY); } catch {}
          advanceToNext({ reason: "ended" });
        }}
      />
      {song && (
        <>
          {/* Desktop player — full-width bar */}
      <div
        id="now-playing-bar"
        inert={showFullPlayer}
        aria-hidden={showFullPlayer}
        className="fixed bottom-[calc(3.5rem+env(safe-area-inset-bottom,0px))] left-0 right-0 z-[900] hidden min-[600px]:block md:bottom-0 cursor-pointer touch-manipulation select-none"
        onClick={openFullPlayer}
      >
        <div className="relative border-t border-neutral-200 bg-white shadow-sm">
          <div className="mx-auto max-w-screen-2xl px-5 lg:px-8">
            <ThinProgress
              variant="bar"
              audioRef={audioRef}
              duration={duration}
              onSeek={handleSeek}
            />
          </div>

          {/* Body */}
          <div className="relative z-10 h-[66px] px-5 lg:px-8">
            <div className="mx-auto flex h-full max-w-screen-2xl items-center gap-x-5">
              {/* Left — song info */}
              <div className="flex w-[180px] shrink-0 items-center gap-3 sm:w-[220px] md:w-[260px]">
                <SongAvatar title={song.title} size="row" variant="mono" />
                <div className="min-w-0">
                  <button
                    type="button"
                    aria-label={`Open now playing: ${song.title}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      openFullPlayer();
                    }}
                    className="block w-full truncate text-left text-sm font-semibold leading-5 tracking-tight text-neutral-900"
                  >
                    {song.title}
                  </button>
                  {isBusy ? (
                    <p className="truncate text-xs font-semibold text-accent">
                      {isPreparing ? "Opening…" : "Buffering…"}
                    </p>
                  ) : (
                    <p className="mt-0.5 truncate text-xs font-medium leading-4 text-neutral-500">
                      {song.author}
                    </p>
                  )}
                </div>
              </div>

              {/* Center — controls */}
              <div className="flex-1 flex flex-col items-center gap-0.5">
                <div className="flex items-center gap-x-1">
                  <button
                    type="button"
                    aria-label="Toggle shuffle"
                    aria-pressed={isShuffle}
                    onClick={(e) => {
                      e.stopPropagation();
                      setIsShuffle(!isShuffle);
                    }}
                    className={`hidden rounded-full p-2 transition-colors active:scale-90 md:flex ${
                      isShuffle
                        ? "text-accent"
                        : "text-neutral-500 hover:text-neutral-900"
                    }`}
                  >
                    <Shuffle size={15} />
                  </button>

                  <button
                    type="button"
                    aria-label="Previous track"
                    onClick={(e) => { e.stopPropagation(); onPlayPrevious(); }}
                    className="rounded-full p-2 text-neutral-500 transition active:scale-90 hover:text-neutral-900"
                  >
                    <SkipBack size={17} fill="currentColor" />
                  </button>

                  <button
                    type="button"
                    aria-label={isBusy ? "Loading" : isPlaying ? "Pause" : "Play"}
                    onClick={(e) => { e.stopPropagation(); togglePlay(); }}
                    className="mx-1.5 flex h-10 w-10 items-center justify-center rounded-full bg-accent text-white shadow-sm transition hover:bg-accent/90 active:scale-95"
                  >
                    {isBusy ? (
                      <BusySpinner size={18} />
                    ) : isPlaying ? (
                      <Pause size={20} fill="currentColor" />
                    ) : (
                      <Play size={20} fill="currentColor" className="ml-0.5" />
                    )}
                  </button>

                  <button
                    type="button"
                    aria-label="Next track"
                    onClick={(e) => { e.stopPropagation(); onPlayNext(); }}
                    className="rounded-full p-2 text-neutral-500 transition active:scale-90 hover:text-neutral-900"
                  >
                    <SkipForward size={17} fill="currentColor" />
                  </button>

                  <button
                    type="button"
                    aria-label={REPEAT_LABELS[repeatMode]}
                    aria-pressed={repeatActive}
                    onClick={(e) => { e.stopPropagation(); cycleRepeat(); }}
                    className={`hidden rounded-full p-2 transition-colors active:scale-90 md:flex ${
                      repeatActive
                        ? "text-accent"
                        : "text-neutral-500 hover:text-neutral-900"
                    }`}
                  >
                    <RepeatIcon size={15} />
                  </button>
                </div>
                <TimeReadout audioRef={audioRef} duration={duration} />
              </div>

              {/* Right — volume */}
              <div className="flex items-center justify-end gap-1 shrink-0 md:gap-2">
                <button
                  type="button"
                  aria-label={isLiked ? "Remove from saved songs" : "Save song"}
                  onClick={(e) => { e.stopPropagation(); toggleLike(); }}
                  className={`rounded-full p-2 transition ${
                    isLiked ? "text-accent" : "text-neutral-500 hover:text-accent"
                  }`}
                >
                  <Heart size={18} fill={isLiked ? "currentColor" : "none"} />
                </button>
                <button
                  type="button"
                  aria-label="Share this song"
                  onClick={handleShare}
                  className={`rounded-full p-2 transition ${
                    shareFeedback === "copied"
                      ? "text-green-600"
                      : shareFeedback === "failed"
                        ? "text-red-600"
                        : "text-neutral-500 hover:text-accent"
                  }`}
                >
                  {shareFeedback === "copied" ? (
                    <Check size={18} strokeWidth={3} />
                  ) : (
                    <Share2 size={18} />
                  )}
                </button>
                {/* Touch devices have hardware volume; a slider there is a
                    target that can't be hit accurately. */}
                <div className="hidden items-center gap-1 md:flex [@media(pointer:coarse)]:hidden">
                  <button
                    type="button"
                    aria-label={isMuted || volume === 0 ? "Unmute" : "Mute"}
                    onClick={(e) => { e.stopPropagation(); toggleMute(); }}
                    className="rounded-full p-2 text-neutral-500 transition hover:text-accent"
                  >
                    {isMuted || volume === 0 ? (
                      <VolumeX size={18} />
                    ) : (
                      <Volume size={18} />
                    )}
                  </button>
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.05"
                    value={isMuted ? 0 : volume}
                    aria-label="Volume"
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      setVolume(v);
                      if (v > 0) setIsMuted(false);
                    }}
                    className="volume-slider w-20 lg:w-28"
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Mobile floating mini-player card */}
      <div
        id="mobile-now-playing-bar"
        inert={showFullPlayer}
        aria-hidden={showFullPlayer}
        className="fixed left-3 right-3 bottom-[calc(4.25rem+env(safe-area-inset-bottom,0px))] z-[900] min-[600px]:hidden cursor-pointer touch-manipulation select-none overflow-hidden rounded-[1.25rem] border border-neutral-200/80 bg-white/95 shadow-[0_18px_44px_-18px_rgba(15,23,42,0.4)] backdrop-blur-2xl transition active:scale-[0.985]"
        onClick={openFullPlayer}
      >
        <ThinProgress
          audioRef={audioRef}
          duration={duration}
          onSeek={handleSeek}
          trackClassName="rounded-r-full"
          interactive={false}
        />
        <div className="flex items-center gap-2 py-2.5 pl-3 pr-2.5">
          {/* Whole left zone opens the player. When only the title line was the
              target, a tap on the artwork or the row's padding did nothing. */}
          <button
            type="button"
            aria-label={`Open now playing: ${song.title}`}
            onClick={(e) => {
              e.stopPropagation();
              openFullPlayer();
            }}
            className="flex min-w-0 flex-1 items-center gap-3 rounded-xl py-0.5 text-left"
          >
            <SongAvatar title={song.title} size="row" variant="mono" />
            <div className="min-w-0">
              <span className="block truncate text-sm font-semibold leading-5 tracking-tight text-neutral-900">
                {song.title}
              </span>
              {isBusy ? (
                <span className="mt-0.5 block truncate text-xs font-semibold leading-4 text-accent">
                  {isPreparing ? "Opening…" : "Buffering…"}
                </span>
              ) : (
                <span className="mt-0.5 block truncate text-xs font-medium leading-4 text-neutral-500">
                  {song.author}
                </span>
              )}
            </div>
          </button>
          {/* Play/Pause and Next only: Previous and Save live in the expanded
              player, and every 44px target here came off the title. */}
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              aria-label={isBusy ? "Loading" : isPlaying ? "Pause" : "Play"}
              onClick={(e) => { e.stopPropagation(); togglePlay(); }}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-accent text-white shadow-md ring-1 ring-black/5 transition active:scale-90 hover:bg-accent/90"
            >
              {isBusy ? (
                <BusySpinner size={16} />
              ) : isPlaying ? (
                <Pause size={18} fill="currentColor" />
              ) : (
                <Play size={18} fill="currentColor" className="ml-0.5" />
              )}
            </button>
            <button
              type="button"
              aria-label="Next track"
              onClick={(e) => { e.stopPropagation(); onPlayNext(); }}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-neutral-500 transition active:scale-90 hover:bg-neutral-100 hover:text-neutral-900"
            >
              <SkipForward size={17} fill="currentColor" />
            </button>
          </div>
        </div>
      </div>

      {/* Full-screen player overlay */}
      {showFullPlayer && (
        <div
          ref={modalRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="player-title"
          className="player-surface player-dark fixed inset-0 z-[1000] flex h-dvh flex-col overflow-hidden animate-fade-in text-white"
        >
          {/* Swipe-down grabber */}
          <div
            aria-hidden="true"
            onPointerDown={onGrabberDown}
            onPointerUp={onGrabberUp}
            onPointerCancel={() => { swipeStartRef.current = null; }}
            className="player-grabber relative z-10 flex h-6 shrink-0 touch-none items-center justify-center md:hidden"
          >
            <span className="h-1.5 w-10 rounded-full bg-white/25" />
          </div>

          <div className="relative z-30 mx-auto grid w-full max-w-7xl shrink-0 grid-cols-[2.75rem_1fr_2.75rem] items-center gap-3 px-5 pb-3 pt-[max(env(safe-area-inset-top,0px),0.5rem)] md:px-10 md:pb-4 md:pt-5">
            <button
              ref={closeButtonRef}
              type="button"
              aria-label="Close player"
              onClick={closeFullPlayer}
              className="tap-sm flex h-11 w-11 items-center justify-center rounded-full border border-white/10 bg-white/[0.06] text-white/75 transition hover:bg-white/15 hover:text-white md:h-10 md:w-10"
            >
              <ChevronDown size={22} aria-hidden="true" />
            </button>
            <p className="flex items-center justify-center gap-2 text-center text-[11px] font-semibold uppercase tracking-[0.18em] text-white/50 md:text-xs">
              <span
                aria-hidden="true"
                className={`h-1.5 w-1.5 rounded-full transition-colors ${
                  isPlaying ? "bg-white/80" : "bg-white/30"
                }`}
              />
              {showQueue ? "Up next" : "Now playing"}
            </p>
            <SongOverflowMenu
              key={song.id}
              song={song}
              playbackRate={playbackRate}
              onCyclePlaybackRate={cyclePlaybackRate}
              onShare={handleShare}
              onRightsPolicyClick={() => {
                historyPushedRef.current = false;
                setShowFullPlayer(false);
              }}
              onStatus={announce}
              onOfflineChange={setIsOffline}
              dark
            />
          </div>

          {shareFeedback && (
            <div className="pointer-events-none absolute inset-x-0 top-20 z-20 flex justify-center px-6 md:top-24">
              <span
                className={`rounded-full px-4 py-2 text-xs font-semibold shadow-lg ${
                  shareFeedback === "failed"
                    ? "bg-red-50 text-red-700"
                    : "bg-white text-neutral-900"
                }`}
              >
                {shareFeedback === "copied"
                  ? "Link copied"
                  : "Couldn't share — copy the link from your address bar"}
              </span>
            </div>
          )}

          <div className="full-player-body relative z-10 mx-auto flex min-h-0 w-full max-w-7xl flex-1 flex-col md:grid md:grid-cols-[minmax(0,1fr)_minmax(21rem,0.9fr)] md:items-center md:gap-14 md:px-10 md:py-6 lg:gap-24">
            {!showQueue && (
              <div className="full-player-artwork relative flex min-h-0 flex-1 items-center justify-center overflow-hidden px-6 py-2 md:h-full md:px-0 md:py-0" aria-hidden="true">
                <div className="player-artwork-glow pointer-events-none absolute left-1/2 top-1/2 aspect-square w-full max-w-[21rem] -translate-x-1/2 -translate-y-1/2 rounded-full md:max-w-[32rem]" />
                <VinylArtwork
                  title={song.title}
                  isPlaying={isPlaying}
                  sizeClassName="player-vinyl"
                />
              </div>
            )}
            {showQueue && (
              <section id="player-queue" aria-label="Playback queue" className="min-h-0 flex-1 px-5 pb-2 pt-2 sm:px-8 md:h-full md:px-0 md:py-0">
                <PlayerQueue
                  songs={songs}
                  currentSongId={song.id}
                  isPlaying={isPlaying}
                  editable={queueEditable}
                  onSelect={(picked) => onSongSelect(picked, songs)}
                  onPlayNext={addToQueueNext}
                  onRemove={removeFromQueue}
                  onMove={moveInQueue}
                  onClear={clearQueue}
                />
              </section>
            )}

            <div className="full-player-controls mx-4 mb-[calc(env(safe-area-inset-bottom,0px)+0.875rem)] w-auto min-w-0 shrink-0 rounded-[1.75rem] border border-white/[0.13] bg-gradient-to-b from-white/[0.08] via-[#101c31]/75 to-[#0b1322]/85 p-5 shadow-[0_24px_64px_-20px_rgba(0,0,0,0.8),inset_0_1px_0_rgba(255,255,255,0.1)] ring-1 ring-inset ring-white/[0.04] backdrop-blur-2xl backdrop-saturate-150 sm:mx-6 sm:p-6 md:mx-0 md:mb-0 md:w-full md:max-w-lg md:justify-self-center md:rounded-[2rem] md:p-7 md:shadow-[0_24px_56px_-24px_rgba(0,0,0,0.82),inset_0_1px_0_rgba(255,255,255,0.12)]">
              <div className="mb-5 md:mb-6">
                <div className="flex items-center justify-between gap-4 sm:gap-5">
                  <div className="min-w-0 flex-1">
                    <h2 id="player-title" title={song.title} className="truncate text-[18px] font-bold leading-snug tracking-[-0.015em] text-white sm:text-[21px] md:text-2xl">
                      {song.title}
                    </h2>
                    <p title={song.author} className="mt-1 truncate text-[13px] font-medium leading-5 text-white/60 sm:text-sm">
                      {song.author}
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-label={isLiked ? "Remove from saved songs" : "Save song"}
                    aria-pressed={isLiked}
                    disabled={isLikePending}
                    onClick={toggleLike}
                    className={`tap-sm flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-white/12 transition disabled:opacity-50 md:h-10 md:w-10 ${isLiked ? "bg-white/15 text-white" : "bg-white/[0.05] text-white/65 hover:bg-white/12 hover:text-white"}`}
                  >
                    <Heart size={19} fill={isLiked ? "currentColor" : "none"} aria-hidden="true" />
                  </button>
                </div>
                {(isOffline || isBusy) && (
                  <div className="mt-3 flex flex-wrap items-center gap-2 md:mt-4 md:justify-center">
                    {isOffline && (
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.06] px-2.5 py-1 text-[11px] font-semibold text-white/70">
                        <Download size={11} />
                        Available offline
                      </span>
                    )}
                    {isBusy && (
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-white/80">
                        <BusySpinner size={12} />
                        {isPreparing ? "Opening…" : "Buffering…"}
                      </span>
                    )}
                  </div>
                )}
                {audioError && (
                  <button
                    type="button"
                    onClick={retryPlayback}
                    className="mt-3 flex items-center gap-2 rounded-full bg-white/15 px-4 py-2 text-xs font-semibold text-white md:mx-auto"
                  >
                    <AlertTriangle size={14} />
                    {errorCountRef.current > MAX_AUTO_RETRIES
                      ? "Skipping to next track..."
                      : "Playback failed — Tap to retry"}
                  </button>
                )}
              </div>

              <div>
                <SeekBar audioRef={audioRef} duration={duration} onSeek={handleSeek} />

                <div className="player-transport mx-auto mt-3 flex w-full max-w-sm items-center justify-between gap-1 sm:gap-2 md:mt-4">
                  <button
                    type="button"
                    aria-label="Toggle shuffle"
                    aria-pressed={isShuffle}
                    onClick={() => setIsShuffle(!isShuffle)}
                    className={`flex h-11 w-11 items-center justify-center rounded-full transition-colors ${
                      isShuffle ? "bg-white/15 text-white" : "text-white/50 hover:bg-white/5 hover:text-white"
                    }`}
                  >
                    <Shuffle size={18} />
                  </button>

                  <button
                    type="button"
                    aria-label="Previous track"
                    onClick={onPlayPrevious}
                    className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-white/80 transition active:scale-90 hover:text-white"
                  >
                    <SkipBack size={24} fill="currentColor" />
                  </button>

                  <button
                    type="button"
                    aria-label={isBusy ? "Loading" : isPlaying ? "Pause" : "Play"}
                    onClick={togglePlay}
                    className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-gradient-to-b from-white via-white to-[#d8e2f0] text-[#0f172a] shadow-[0_0_0_6px_rgba(255,255,255,0.05),0_16px_36px_-18px_rgba(2,6,23,0.95)] ring-1 ring-white/60 transition active:scale-95 hover:scale-105"
                  >
                    {isBusy ? (
                      <BusySpinner size={26} />
                    ) : isPlaying ? (
                      <Pause size={26} fill="currentColor" />
                    ) : (
                      <Play size={26} fill="currentColor" className="ml-1" />
                    )}
                  </button>

                  <button
                    type="button"
                    aria-label="Next track"
                    onClick={onPlayNext}
                    className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-white/80 transition active:scale-90 hover:text-white"
                  >
                    <SkipForward size={24} fill="currentColor" />
                  </button>

                  <button
                    type="button"
                    aria-label={REPEAT_LABELS[repeatMode]}
                    aria-pressed={repeatActive}
                    onClick={cycleRepeat}
                    className={`flex h-11 w-11 items-center justify-center rounded-full transition-colors ${
                      repeatActive ? "bg-white/15 text-white" : "text-white/50 hover:bg-white/5 hover:text-white"
                    }`}
                  >
                    <RepeatIcon size={18} />
                  </button>
                </div>

                {/* Bottom utilities. Mobile shows a mute/volume button beside
                    equal-width Timer and Queue pills; desktop expands to
                    include the inline volume slider for pointer precision. */}
                <div className="player-utilities mt-5 flex w-full items-center justify-between gap-2.5 border-t border-white/10 pt-4 md:mt-6 md:gap-3 md:pt-5">
                  <div className="flex shrink-0 items-center gap-2 md:min-w-0 md:flex-1">
                    <button
                      type="button"
                      aria-label={isMuted || volume === 0 ? "Unmute" : "Mute"}
                      aria-pressed={isMuted || volume === 0}
                      onClick={toggleMute}
                      className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition md:h-9 md:w-9 ${
                        isMuted || volume === 0
                          ? "bg-white text-[#0f172a] md:bg-white/15 md:text-white"
                          : "bg-white/10 text-white/80 hover:bg-white/20 hover:text-white md:bg-transparent md:text-white/60 md:hover:bg-white/10 md:hover:text-white"
                      }`}
                    >
                      {isMuted || volume === 0 ? (
                        <VolumeX size={17} aria-hidden="true" />
                      ) : (
                        <Volume size={17} aria-hidden="true" />
                      )}
                    </button>
                    <input
                      type="range"
                      min="0"
                      max="1"
                      step="0.05"
                      value={isMuted ? 0 : volume}
                      aria-label="Volume"
                      aria-valuetext={`${Math.round((isMuted ? 0 : volume) * 100)}%`}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        setVolume(v);
                        if (v > 0) setIsMuted(false);
                      }}
                      className="volume-slider hidden w-full min-w-12 max-w-32 md:block"
                    />
                  </div>

                  <div className="flex min-w-0 flex-1 items-center gap-2.5 md:w-auto md:flex-none md:shrink-0">
                    <SleepTimerControl dark fullWidth />
                    <button
                      type="button"
                      aria-label={showQueue ? "Show artwork" : "Show queue"}
                      aria-controls="player-queue"
                      aria-pressed={showQueue}
                      onClick={() => setShowQueue(!showQueue)}
                      className={`flex h-10 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-full px-4 text-xs font-semibold transition md:flex-none md:shrink-0 ${
                        showQueue ? "bg-white text-[#0f172a]" : "bg-white/10 text-white/80 hover:bg-white/20 hover:text-white"
                      }`}
                    >
                      <ListMusic size={15} />
                      <span>{showQueue ? "Artwork" : "Queue"}</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
        </>
      )}
      <p aria-live="polite" role="status" className="sr-only">
        {liveMessage || playbackStatus}
      </p>
    </>
  );
};

export default Player;
