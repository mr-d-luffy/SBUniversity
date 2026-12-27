"use client";

import { useEffect, useRef, useState } from "react";
import { ExternalLink, Play, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";

interface WatchedRange {
  start: number;
  end: number;
}

interface YoutubePlayer {
  getCurrentTime(): number;
  getDuration(): number;
  getPlayerState(): number;
  getPlaylist(): string[];
  getVideoData(): { video_id: string; title: string };
  loadVideoById(videoId: string): void;
  destroy(): void;
}

interface YoutubeApi {
  PlayerState: { PLAYING: number };
  Player: new (
    element: HTMLElement,
    options: {
      videoId?: string;
      playerVars: {
        origin: string;
        rel: number;
        listType?: string;
        list?: string;
      };
      events: {
        onReady: () => void;
        onError: () => void;
        onStateChange?: () => void;
      };
    },
  ) => YoutubePlayer;
}

declare global {
  interface Window {
    YT?: YoutubeApi;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let youtubeApiPromise: Promise<void> | undefined;

function loadYoutubeApi(): Promise<void> {
  if (window.YT?.Player) return Promise.resolve();
  if (youtubeApiPromise) return youtubeApiPromise;

  youtubeApiPromise = new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      if (error) {
        youtubeApiPromise = undefined;
        reject(error);
      } else {
        resolve();
      }
    };
    const previousReady = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      try {
        previousReady?.();
      } finally {
        if (window.YT?.Player) finish();
      }
    };
    const timeout = window.setTimeout(
      () => finish(new Error("YouTube is taking too long to respond. Please retry.")),
      15_000,
    );
    let script = document.getElementById("youtube-iframe-api") as HTMLScriptElement | null;
    if (!script) {
      script = document.createElement("script");
      script.id = "youtube-iframe-api";
      script.src = "https://www.youtube.com/iframe_api";
      script.onerror = () => {
        script?.remove();
        finish(new Error("Could not load the YouTube video player. Please check your connection and retry."));
      };
      document.head.appendChild(script);
    }
  });
  return youtubeApiPromise;
}

function getVideoId(url: string): string | null {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    const parts = parsed.pathname.split("/").filter(Boolean);
    const id =
      host === "youtu.be"
        ? parts[0]
        : parsed.pathname === "/watch"
          ? parsed.searchParams.get("v")
          : ["embed", "shorts", "live"].includes(parts[0]) && parts.length > 1
            ? parts[1]
            : null;
    return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

function mergeRange(ranges: WatchedRange[], start: number, end: number): WatchedRange[] {
  const sorted = [...ranges, { start, end }].sort((a, b) => a.start - b.start);
  return sorted.reduce<WatchedRange[]>((merged, range) => {
    const previous = merged[merged.length - 1];
    if (previous && range.start <= previous.end + 0.25) {
      previous.end = Math.max(previous.end, range.end);
    } else {
      merged.push({ ...range });
    }
    return merged;
  }, []);
}

function watchedSeconds(ranges: WatchedRange[]): number {
  return ranges.reduce((total, range) => total + range.end - range.start, 0);
}

export function YoutubeVideoTracker({
  videoUrl,
  initialProgress,
  trackProgress = true,
  onProgress,
  onWatchHeartbeat,
}: {
  videoUrl: string;
  initialProgress: number;
  trackProgress?: boolean;
  onProgress: (progress: number, durationSeconds: number) => void;
  onWatchHeartbeat?: () => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const rangesRef = useRef<WatchedRange[]>([]);
  const previousSampleRef = useRef<{ time: number; sampledAt: number } | null>(null);
  const lastReportedRef = useRef(Math.floor(initialProgress / 5) * 5);
  const initialProgressRef = useRef(initialProgress);
  const onProgressRef = useRef(onProgress);
  const onWatchHeartbeatRef = useRef(onWatchHeartbeat);
  onProgressRef.current = onProgress;
  onWatchHeartbeatRef.current = onWatchHeartbeat;
  const [progress, setProgress] = useState(initialProgress);
  const [error, setError] = useState<string | null>(null);
  const [playerReloadKey, setPlayerReloadKey] = useState(0);
  const videoId = getVideoId(videoUrl);

  useEffect(() => {
    const container = containerRef.current;
    if (!videoId || !container) return;
    const playerMount = document.createElement("div");
    playerMount.className = "h-full w-full";
    container.replaceChildren(playerMount);
    let player: YoutubePlayer | null = null;
    let timer: ReturnType<typeof setInterval> | undefined;
    let disposed = false;

    void loadYoutubeApi()
      .then(() => {
        if (disposed || !window.YT) return;
        player = new window.YT.Player(playerMount, {
          videoId,
          playerVars: { origin: window.location.origin, rel: 0 },
          events: {
            onReady: () => {
              if (!player) return;
              let lastWatchHeartbeatAt = 0;
              timer = setInterval(() => {
                if (!player || !window.YT || player.getPlayerState() !== window.YT.PlayerState.PLAYING) {
                  previousSampleRef.current = null;
                  lastWatchHeartbeatAt = 0;
                  return;
                }

                const sampledAt = Date.now();
                if (!lastWatchHeartbeatAt || sampledAt - lastWatchHeartbeatAt >= 30_000) {
                  lastWatchHeartbeatAt = sampledAt;
                  onWatchHeartbeatRef.current?.();
                }
                if (!trackProgress) return;

                const time = player.getCurrentTime();
                const duration = player.getDuration();
                const previous = previousSampleRef.current;
                if (previous) {
                  const elapsed = (sampledAt - previous.sampledAt) / 1000;
                  const advanced = time - previous.time;
                  if (advanced > 0 && advanced <= elapsed * 2.25 + 0.5) {
                    rangesRef.current = mergeRange(rangesRef.current, previous.time, time);
                  }
                }
                previousSampleRef.current = { time, sampledAt };

                if (duration > 0) {
                  const observedProgress = Math.min(
                    100,
                    (watchedSeconds(rangesRef.current) / duration) * 100,
                  );
                  const nextProgress = Math.max(
                    initialProgressRef.current,
                    Math.min(100, initialProgressRef.current + observedProgress),
                  );
                  setProgress(nextProgress);
                  const reportAt = Math.floor(nextProgress / 5) * 5;
                  if (reportAt > lastReportedRef.current) {
                    lastReportedRef.current = reportAt;
                    onProgressRef.current(reportAt, duration);
                  }
                }
              }, 1000);
            },
            onError: () => setError("This YouTube video cannot be embedded. Ask your teacher to check its sharing settings."),
          },
        });
      })
      .catch((loadError: unknown) => {
        setError(loadError instanceof Error ? loadError.message : "Could not load the YouTube player.");
      });

    return () => {
      disposed = true;
      if (timer) clearInterval(timer);
      player?.destroy();
      container.replaceChildren();
    };
  }, [playerReloadKey, trackProgress, videoId]);

  if (!videoId) {
    return <p className="mt-3 text-sm text-danger">This video link is not a supported YouTube URL.</p>;
  }

  return (
    <div className="mt-3 space-y-2">
      <div className="aspect-video w-full max-w-full overflow-hidden rounded-lg bg-black">
        <div ref={containerRef} className="h-full w-full" />
      </div>
      <div className="flex justify-end">
        <Button
          type="button"
          size="sm"
          variant="secondary"
          aria-label="Reload video player"
          title="Reload only this video player"
          onClick={() => {
            previousSampleRef.current = null;
            setError(null);
            setPlayerReloadKey((key) => key + 1);
          }}
        >
          <RotateCw size={13} aria-hidden />
          Reload video
        </Button>
      </div>
      {trackProgress && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-ink-muted">
            <span>Watched progress</span>
            <span>{Math.floor(progress)}% · 80% required</span>
          </div>
          <div
            className="h-2 overflow-hidden rounded-full bg-cream-200"
            role="progressbar"
            aria-label="Video watched progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.floor(progress)}
          >
            <div className="h-full rounded-full bg-green-700 transition-[width]" style={{ width: `${progress}%` }} />
          </div>
        </>
      )}
      {error && <p className="break-words text-xs text-danger">{error}</p>}
    </div>
  );
}

interface PlaylistVideoState {
  progress_percent: number;
  status?: "pending_review" | "completed" | "rejected" | "revoked" | null;
}

export function YoutubePlaylistTracker({
  playlistUrl,
  videoStates,
  onProgress,
  onWatchHeartbeat,
  onSubmit,
  onVideoIds,
  submittingVideoId,
}: {
  playlistUrl: string;
  videoStates: Record<string, PlaylistVideoState>;
  onProgress: (videoId: string, progress: number, durationSeconds: number) => void;
  onWatchHeartbeat?: () => void;
  onSubmit: (videoId: string, title: string) => void;
  onVideoIds: (videoIds: string[]) => void;
  submittingVideoId?: string | null;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<YoutubePlayer | null>(null);
  const rangesRef = useRef<Record<string, WatchedRange[]>>({});
  const previousSampleRef = useRef<{
    videoId: string;
    time: number;
    sampledAt: number;
  } | null>(null);
  const lastReportedRef = useRef<Record<string, number>>({});
  const initialProgressRef = useRef<Record<string, number>>({});
  const onProgressRef = useRef(onProgress);
  const onWatchHeartbeatRef = useRef(onWatchHeartbeat);
  const onVideoIdsRef = useRef(onVideoIds);
  const videoStatesRef = useRef(videoStates);
  onProgressRef.current = onProgress;
  onWatchHeartbeatRef.current = onWatchHeartbeat;
  onVideoIdsRef.current = onVideoIds;
  videoStatesRef.current = videoStates;
  const [videoIds, setVideoIds] = useState<string[]>([]);
  const [activeVideoId, setActiveVideoId] = useState<string | null>(null);
  const activeVideoIdRef = useRef<string | null>(null);
  const [titles, setTitles] = useState<Record<string, string>>({});
  const [localProgress, setLocalProgress] = useState<Record<string, number>>({});
  const [error, setError] = useState<string | null>(null);
  const [loadRequested, setLoadRequested] = useState(false);
  const [loadingPlaylist, setLoadingPlaylist] = useState(false);
  const [visibleVideoCount, setVisibleVideoCount] = useState(50);
  const [retryCount, setRetryCount] = useState(0);
  const playlistLoadedRef = useRef(false);

  let playlistId: string | null = null;
  try {
    const parsedUrl = new URL(playlistUrl);
    if (
      ["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"].includes(
        parsedUrl.hostname.toLowerCase(),
      )
    ) {
      playlistId = parsedUrl.searchParams.get("list");
    }
  } catch {
    playlistId = null;
  }
  if (!playlistId || !/^[A-Za-z0-9_-]{10,100}$/.test(playlistId)) {
    playlistId = null;
  }

  useEffect(() => {
    if (!playlistId || !loadRequested || !containerRef.current) return;
    let player: YoutubePlayer | null = null;
    let timer: number | undefined;
    let discoveryTimer: number | undefined;
    let timeout: number | undefined;
    let disposed = false;
    let trackingStarted = false;
    let lastWatchHeartbeatAt = 0;

    setLoadingPlaylist(true);
    setError(null);
    playlistLoadedRef.current = false;
    timeout = window.setTimeout(() => {
      if (disposed || playlistLoadedRef.current) return;
      setLoadingPlaylist(false);
      setError("YouTube could not load this playlist. It may be private, restricted, or temporarily unavailable.");
      if (discoveryTimer) window.clearInterval(discoveryTimer);
      if (timer) window.clearInterval(timer);
      player?.destroy();
      player = null;
      playerRef.current = null;
    }, 20_000);
    void loadYoutubeApi()
      .then(() => {
        if (disposed || !containerRef.current || !window.YT?.Player) return;
        const publishPlaylist = () => {
          if (disposed || !player) return false;
          const ids = (player.getPlaylist() ?? []).filter((id) => /^[A-Za-z0-9_-]{11}$/.test(id));
          if (ids.length === 0) return false;

          playlistLoadedRef.current = true;
          if (timeout) window.clearTimeout(timeout);
          timeout = undefined;
          setVideoIds(ids);
          onVideoIdsRef.current(ids);
          setLoadingPlaylist(false);
          setError(null);
          if (!activeVideoIdRef.current) {
            setActiveVideoId(ids[0]);
            activeVideoIdRef.current = ids[0];
          }
          if (discoveryTimer) window.clearInterval(discoveryTimer);

          if (trackingStarted) return true;
          trackingStarted = true;
          timer = window.setInterval(() => {
            if (
              !player ||
              !window.YT ||
              player.getPlayerState() !== window.YT.PlayerState.PLAYING
            ) {
              previousSampleRef.current = null;
              lastWatchHeartbeatAt = 0;
              return;
            }

            const sampledAt = Date.now();
            if (!lastWatchHeartbeatAt || sampledAt - lastWatchHeartbeatAt >= 30_000) {
              lastWatchHeartbeatAt = sampledAt;
              onWatchHeartbeatRef.current?.();
            }
            const currentVideoId = player.getVideoData().video_id || activeVideoIdRef.current;
            if (!currentVideoId) return;
            const time = player.getCurrentTime();
            const duration = player.getDuration();
            const previous = previousSampleRef.current;
            if (previous?.videoId === currentVideoId) {
              const elapsed = (sampledAt - previous.sampledAt) / 1000;
              const advanced = time - previous.time;
              if (advanced > 0 && advanced <= elapsed * 2.25 + 0.5) {
                rangesRef.current[currentVideoId] = mergeRange(
                  rangesRef.current[currentVideoId] ?? [],
                  previous.time,
                  time,
                );
              }
            }
            previousSampleRef.current = { videoId: currentVideoId, time, sampledAt };
            if (duration <= 0) return;

            const baseline =
              initialProgressRef.current[currentVideoId] ??
              (initialProgressRef.current[currentVideoId] =
                videoStatesRef.current[currentVideoId]?.progress_percent ?? 0);
            const observed = Math.min(
              100,
              (watchedSeconds(rangesRef.current[currentVideoId] ?? []) / duration) * 100,
            );
            const progress = Math.max(baseline, Math.min(100, baseline + observed));
            setLocalProgress((current) => ({ ...current, [currentVideoId]: progress }));
            const reportAt = Math.floor(progress / 5) * 5;
            const submissionStatus = videoStatesRef.current[currentVideoId]?.status;
            if (
              submissionStatus !== "pending_review" &&
              submissionStatus !== "completed" &&
              reportAt > (lastReportedRef.current[currentVideoId] ?? Math.floor(baseline / 5) * 5)
            ) {
              lastReportedRef.current[currentVideoId] = reportAt;
              onProgressRef.current(currentVideoId, reportAt, duration);
            }
          }, 1000);
          return true;
        };

        player = new window.YT.Player(containerRef.current, {
          playerVars: {
            origin: window.location.origin,
            rel: 0,
            listType: "playlist",
            list: playlistId,
          },
          events: {
            onReady: () => {
              publishPlaylist();
              discoveryTimer = window.setInterval(publishPlaylist, 500);
            },
            onStateChange: () => {
              if (!player) return;
              publishPlaylist();
              const current = player.getVideoData();
              if (current.video_id) {
                activeVideoIdRef.current = current.video_id;
                setActiveVideoId(current.video_id);
                if (current.title) {
                  setTitles((existing) => ({ ...existing, [current.video_id]: current.title }));
                }
              }
            },
            onError: () => {
              if (discoveryTimer) window.clearInterval(discoveryTimer);
              if (timer) window.clearInterval(timer);
              if (timeout) window.clearTimeout(timeout);
              timeout = undefined;
              setLoadingPlaylist(false);
              setError("YouTube could not play this playlist here. Try again or open it directly on YouTube.");
              player?.destroy();
              player = null;
              playerRef.current = null;
            },
          },
        });
        playerRef.current = player;
      })
      .catch((loadError: unknown) => {
        if (disposed) return;
        if (timeout) window.clearTimeout(timeout);
        timeout = undefined;
        setLoadingPlaylist(false);
        setError(loadError instanceof Error ? loadError.message : "Could not load the YouTube player.");
      });

    return () => {
      disposed = true;
      if (timer) window.clearInterval(timer);
      if (discoveryTimer) window.clearInterval(discoveryTimer);
      if (timeout) window.clearTimeout(timeout);
      player?.destroy();
      playerRef.current = null;
    };
  }, [loadRequested, playlistId, retryCount]);

  if (!playlistId) {
    return <p className="mt-3 text-sm text-danger">This is not a supported YouTube playlist URL.</p>;
  }

  return (
    <div className="mt-3 space-y-3">
      {loadRequested && !error ? (
        <div className="aspect-video w-full max-w-full overflow-hidden rounded-lg bg-black">
          <div ref={containerRef} className="h-full w-full" />
        </div>
      ) : !loadRequested ? (
        <div className="flex flex-col gap-3 rounded-xl border border-cream-200 bg-cream-50 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-green-900">YouTube playlist</p>
            <p className="mt-1 text-xs text-ink-muted">Load the playlist when you are ready to watch.</p>
          </div>
          <Button type="button" size="sm" variant="primary" onClick={() => setLoadRequested(true)}>
            <Play size={14} aria-hidden /> Load playlist
          </Button>
        </div>
      ) : null}
      {loadRequested && loadingPlaylist && (
        <div className="space-y-2" aria-busy="true" aria-label="Loading playlist videos">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      )}
      {videoIds.length > 0 && (
        <ol className="max-h-80 divide-y divide-cream-200 overflow-y-auto rounded-lg border border-cream-200">
          {videoIds.slice(0, visibleVideoCount).map((videoId, index) => {
            const state = videoStates[videoId];
            const progress = Math.max(
              state?.progress_percent ?? 0,
              localProgress[videoId] ?? 0,
            );
            const status = state?.status;
            return (
              <li key={videoId} className="flex flex-wrap items-center gap-2 p-2.5">
                <button
                  type="button"
                  aria-current={activeVideoId === videoId ? "true" : undefined}
                  onClick={() => {
                    setActiveVideoId(videoId);
                    activeVideoIdRef.current = videoId;
                    previousSampleRef.current = null;
                    setError(null);
                    playerRef.current?.loadVideoById(videoId);
                  }}
                  className="min-h-11 min-w-0 flex-1 truncate text-left text-sm font-semibold text-green-900 hover:text-green-700"
                >
                  {index + 1}. {titles[videoId] || `Video ${index + 1}`}
                  <span className="ml-2 text-xs font-normal text-ink-muted">
                    {Math.floor(progress)}% watched
                  </span>
                </button>
                {status === "completed" ? (
                  <span className="text-xs font-semibold text-green-800">Completed</span>
                ) : status === "pending_review" ? (
                  <span className="text-xs font-semibold text-ink-muted">Awaiting review</span>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={
                      progress < 80 ||
                      submittingVideoId === videoId
                    }
                    onClick={() => onSubmit(videoId, titles[videoId] || `Video ${index + 1}`)}
                  >
                    {submittingVideoId === videoId
                      ? "Submitting…"
                      : status === "rejected"
                        ? "Resubmit"
                        : progress < 80
                          ? "Watch 80%"
                          : "Submit"}
                  </Button>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {videoIds.length > visibleVideoCount && (
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={() => setVisibleVideoCount((count) => count + 50)}
        >
          Show more videos ({videoIds.length - visibleVideoCount} remaining)
        </Button>
      )}
      {error && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-danger/30 bg-danger-bg p-3">
          <p role="alert" className="min-w-0 flex-1 break-words text-xs text-danger">{error}</p>
          <Button type="button" size="sm" variant="secondary" onClick={() => {
            setVideoIds([]);
            setError(null);
            setRetryCount((count) => count + 1);
          }}>
            <RotateCw size={13} aria-hidden /> Retry
          </Button>
          <a
            href={playlistUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-11 items-center gap-1 rounded-lg px-2 text-xs font-semibold text-green-700 hover:bg-cream-100"
          >
            <ExternalLink size={13} aria-hidden /> Open on YouTube
          </a>
        </div>
      )}
    </div>
  );
}
