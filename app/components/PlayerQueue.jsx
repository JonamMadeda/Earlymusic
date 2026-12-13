"use client";

import { useEffect, useRef } from "react";
import { ChevronDown, ChevronUp, ListPlus, ListX, X } from "lucide-react";
import SongAvatar from "./SongAvatar";
import { formatTime, sumDurations, toSeconds } from "@/lib/timeFormat";

/**
 * The now-playing queue. Rows stay tappable to jump to a track; the trailing
 * actions edit what plays next without disturbing the current song.
 * Rendered only inside the full player, so it is styled for that dark surface:
 * white alphas throughout, because a navy focus ring or label would vanish.
 */
const PlayerQueue = ({
  songs,
  currentSongId,
  isPlaying,
  editable,
  onSelect,
  onPlayNext,
  onRemove,
  onMove,
  onClear,
}) => {
  const listRef = useRef(null);
  const { seconds, known, total } = sumDurations(songs);

  // Opening the queue used to land at the top of the library while the playing
  // track sat hundreds of rows down.
  useEffect(() => {
    const list = listRef.current;
    const current = list?.querySelector('[data-current="true"]');
    if (!list || !current) return;
    const top = current.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
    list.scrollTop = Math.max(0, top - (list.clientHeight - current.clientHeight) / 2);
  }, [currentSongId]);

  const actionClass =
    "flex h-9 w-9 items-center justify-center rounded-full text-white/45 transition hover:bg-white/10 hover:text-white sm:h-8 sm:w-8";

  return (
    <div className="@container flex h-full flex-col overflow-hidden">
      <div className="flex items-center justify-between gap-3 border-b border-white/10 pb-3">
        <div className="min-w-0">
          <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-white/80">
            Queue ({total})
          </p>
          {known > 0 && (
            <p className="mt-1 truncate text-xs text-white/50">
              {formatTime(seconds)}
              {known < total ? ` of ${total} tracks timed` : " total"}
            </p>
          )}
        </div>
        {editable && total > 1 && (
          <button
            type="button"
            onClick={onClear}
            className="flex shrink-0 items-center gap-1.5 rounded-full bg-white/10 px-3 py-1.5 text-xs font-semibold text-white/80 transition hover:bg-white/20 hover:text-white"
          >
            <ListX size={13} />
            Clear
          </button>
        )}
      </div>

      {total === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center py-16 text-white/35">
          <ListX size={26} strokeWidth={1.5} />
          <p className="mt-3 text-[13px] font-medium text-white/60">
            Nothing queued. Pick a song to start.
          </p>
        </div>
      ) : (
        <div
          ref={listRef}
          className="custom-scrollbar flex-1 space-y-2 overflow-y-auto pr-1 pt-3"
        >
          {songs.map((item, index) => {
            const isCurrent = item.id === currentSongId;
            const secondsValue = toSeconds(item.duration);
            return (
              <div
                key={item.id ?? index}
                data-current={isCurrent ? "true" : undefined}
                className={`flex flex-wrap items-center gap-1 rounded-2xl p-1.5 transition ${
                  isCurrent
                    ? "border border-white/15 bg-white/10 shadow-sm"
                    : "border border-transparent hover:bg-white/5"
                }`}
              >
                {/* Narrow queue columns (phones, and the landscape split
                    view) put the row actions on their own line. Four icons
                    used to squeeze the title down to a few letters or none. */}
                <button
                  type="button"
                  onClick={() => onSelect(item)}
                  aria-current={isCurrent ? "true" : undefined}
                  className="flex w-full min-w-0 items-center gap-2.5 rounded-xl p-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-white/60 @min-[24rem]:w-auto @min-[24rem]:flex-1"
                >
                  <span className="w-4 shrink-0 text-center text-[11px] tabular-nums text-white/45">
                    {index + 1}
                  </span>
                  <SongAvatar title={item.title} size="sm" variant="mono" dark />
                  <span className="min-w-0 flex-1">
                    <span
                      className={`block truncate text-[13px] leading-5 ${
                        isCurrent ? "font-bold text-white" : "font-semibold text-white/90"
                      }`}
                    >
                      {item.title}
                    </span>
                    <span className="block truncate text-[11px] leading-4 text-white/55">
                      {item.author}
                      {secondsValue != null && ` · ${formatTime(secondsValue)}`}
                    </span>
                  </span>
                  {isCurrent && isPlaying && (
                    <span className="waveform flex h-3.5 items-center text-white" aria-hidden="true">
                      <span /><span /><span /><span />
                    </span>
                  )}
                </button>

                {editable && (
                  <span className="ml-auto flex shrink-0 items-center">
                    <button
                      type="button"
                      aria-label={`Move ${item.title} up`}
                      disabled={index === 0}
                      onClick={() => onMove(index, index - 1)}
                      className={`${actionClass} disabled:opacity-30 disabled:hover:bg-transparent`}
                    >
                      <ChevronUp size={14} />
                    </button>
                    <button
                      type="button"
                      aria-label={`Move ${item.title} down`}
                      disabled={index === songs.length - 1}
                      onClick={() => onMove(index, index + 1)}
                      className={`${actionClass} disabled:opacity-30 disabled:hover:bg-transparent`}
                    >
                      <ChevronDown size={14} />
                    </button>
                    <button
                      type="button"
                      aria-label={`Play ${item.title} next`}
                      onClick={() => onPlayNext(item)}
                      className={actionClass}
                    >
                      <ListPlus size={14} />
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove ${item.title} from the queue`}
                      disabled={isCurrent}
                      onClick={() => onRemove(item.id)}
                      className={`${actionClass} disabled:opacity-30 disabled:hover:bg-transparent`}
                    >
                      <X size={14} />
                    </button>
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default PlayerQueue;