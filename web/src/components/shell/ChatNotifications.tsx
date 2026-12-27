"use client";

import { useAuth } from "@clerk/nextjs";
import { Bell, Check, Clipboard, KeyRound, MessageSquare } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, getDevAuthToken } from "@/lib/api";
import { Skeleton } from "@/components/ui/Skeleton";

interface ChatConversation {
  id: string;
  title: string;
  last_message?: string | null;
  last_message_at?: string | null;
  last_message_is_mine: boolean;
}

interface CourseKeyRequest {
  id: string;
  course_id: string;
  course_title: string;
  status: "pending" | "approved" | "rejected" | "activated";
  access_key?: string | null;
}

type ReadTimestamps = Record<string, string>;

type WindowWithWebkitAudio = Window &
  typeof globalThis & {
    webkitAudioContext?: typeof AudioContext;
  };

function parseReadTimestamps(value: unknown): ReadTimestamps {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    !Object.values(value).every(
      (timestamp) => typeof timestamp === "string" && Number.isFinite(Date.parse(timestamp)),
    )
  ) {
    throw new Error("Saved chat notification state is invalid.");
  }
  return value as ReadTimestamps;
}

function isUnread(conversation: ChatConversation, readTimestamps: ReadTimestamps): boolean {
  if (!conversation.last_message_at) return false;
  const messageTime = Date.parse(conversation.last_message_at);
  const readTime = Date.parse(readTimestamps[conversation.id] ?? "");
  return Number.isFinite(messageTime) && messageTime > (Number.isFinite(readTime) ? readTime : 0);
}

export function ChatNotifications({ role }: { role: "student" | "teacher" | "admin" }) {
  const { getToken, userId } = useAuth();
  const [conversations, setConversations] = useState<ChatConversation[]>([]);
  const [courseKeyRequests, setCourseKeyRequests] = useState<CourseKeyRequest[]>([]);
  const [readTimestamps, setReadTimestamps] = useState<ReadTimestamps>({});
  const [loaded, setLoaded] = useState(false);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedKeyId, setCopiedKeyId] = useState<string | null>(null);
  const requestingRef = useRef(false);
  const keyRefreshVersionRef = useRef(0);
  const audioContextRef = useRef<AudioContext | null>(null);
  const notificationCountRef = useRef<number | null>(null);
  const storageKey = `sbu-chat-notification-read:${userId ?? role}`;

  const unlockNotificationSound = useCallback(() => {
    if (typeof window === "undefined") return;
    const AudioContextConstructor =
      window.AudioContext ??
      (window as WindowWithWebkitAudio).webkitAudioContext;
    if (!AudioContextConstructor) return;
    if (!audioContextRef.current) {
      audioContextRef.current = new AudioContextConstructor();
    }
    if (audioContextRef.current.state === "suspended") {
      void audioContextRef.current.resume();
    }
  }, []);

  const playNotificationSound = useCallback(() => {
    unlockNotificationSound();
    const context = audioContextRef.current;
    if (!context || context.state !== "running") return;

    const now = context.currentTime;
    const gain = context.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.12, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.28);
    gain.connect(context.destination);

    [659.25, 830.61].forEach((frequency, index) => {
      const oscillator = context.createOscillator();
      oscillator.type = "sine";
      oscillator.frequency.setValueAtTime(frequency, now + index * 0.09);
      oscillator.connect(gain);
      oscillator.start(now + index * 0.09);
      oscillator.stop(now + 0.28);
    });
  }, [unlockNotificationSound]);

  const refresh = useCallback(async () => {
    if (requestingRef.current) return;
    requestingRef.current = true;
    const keyRefreshVersion = keyRefreshVersionRef.current;
    try {
      let token = await getToken();
      if (!token && (process.env.NEXT_PUBLIC_DEMO_MODE === "true" || process.env.NODE_ENV === "development")) {
        token = getDevAuthToken(role);
      }
      const data = await api<ChatConversation[]>("/community-chat/conversations", token ?? undefined);
      let keyRequests: CourseKeyRequest[] = [];
      let keyLoadError: string | null = null;
      if (role === "student") {
        try {
          keyRequests = await api<CourseKeyRequest[]>(
            "/student/course-key-requests",
            token ?? undefined,
          );
        } catch (keyError) {
          keyLoadError = keyError instanceof Error
            ? keyError.message
            : "Could not load approved course keys.";
        }
      }
      let savedReads: ReadTimestamps = {};
      let hasSavedReads = false;
      try {
        const saved = window.localStorage.getItem(storageKey);
        if (saved !== null) {
          savedReads = parseReadTimestamps(JSON.parse(saved));
          hasSavedReads = true;
        }
      } catch (storageError) {
        throw new Error(
          storageError instanceof Error
            ? storageError.message
            : "Could not read saved chat notification state.",
        );
      }

      if (!hasSavedReads) {
        savedReads = Object.fromEntries(
          data.flatMap((conversation) =>
            conversation.last_message_at
              ? [[conversation.id, conversation.last_message_at]]
              : [],
          ),
        );
        window.localStorage.setItem(storageKey, JSON.stringify(savedReads));
      }
      const visibleConversations = data.filter(
        (conversation) => !conversation.last_message_is_mine,
      );
      const unreadCount = visibleConversations.filter((conversation) =>
        isUnread(conversation, savedReads),
      ).length;
      const approvedKeyCount = keyRequests.filter(
        (request) =>
          request.status === "approved" &&
          typeof request.access_key === "string" &&
          request.access_key.length > 0,
      ).length;
      const nextNotificationCount = unreadCount + approvedKeyCount;
      const previousNotificationCount = notificationCountRef.current;
      if (
        previousNotificationCount !== null &&
        nextNotificationCount > previousNotificationCount
      ) {
        playNotificationSound();
      }
      notificationCountRef.current = nextNotificationCount;
      setReadTimestamps(savedReads);
      setConversations(visibleConversations);
      if (keyRefreshVersion === keyRefreshVersionRef.current) {
        setCourseKeyRequests(keyRequests);
      }
      setLoaded(true);
      setError(keyLoadError);
    } catch (refreshError) {
      setError(
        refreshError instanceof Error
          ? refreshError.message
          : "Could not load chat notifications.",
      );
    } finally {
      requestingRef.current = false;
    }
  }, [getToken, playNotificationSound, role, storageKey]);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, role === "student" ? 15000 : 30000);
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [refresh, role]);

  useEffect(() => {
    if (role !== "student") return;
    const handleCourseKeyActivated = (event: Event) => {
      const courseId = (event as CustomEvent<{ courseId?: string }>).detail?.courseId;
      if (courseId) {
        keyRefreshVersionRef.current += 1;
        notificationCountRef.current = Math.max(
          0,
          (notificationCountRef.current ?? 0) - 1,
        );
        setCourseKeyRequests((current) =>
          current.filter(
            (request) =>
              request.course_id !== courseId || request.status !== "approved",
          ),
        );
      }
    };
    window.addEventListener("sbu:course-key-activated", handleCourseKeyActivated);
    return () =>
      window.removeEventListener("sbu:course-key-activated", handleCourseKeyActivated);
  }, [role]);

  useEffect(() => {
    if (!open) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [open]);

  const unreadConversations = conversations.filter((conversation) =>
    isUnread(conversation, readTimestamps),
  );
  const approvedCourseKeys = courseKeyRequests.filter(
    (request): request is CourseKeyRequest & { access_key: string } =>
      request.status === "approved" &&
      typeof request.access_key === "string" &&
      request.access_key.length > 0,
  );
  const notificationCount = unreadConversations.length + approvedCourseKeys.length;

  const copyCourseKey = async (request: CourseKeyRequest & { access_key: string }) => {
    try {
      await navigator.clipboard.writeText(request.access_key);
      setCopiedKeyId(request.id);
      setError(null);
    } catch {
      setError("Could not copy the course key. Select and copy it manually.");
    }
  };

  const markAllAsRead = () => {
    const nextReads = { ...readTimestamps };
    for (const conversation of conversations) {
      if (conversation.last_message_at) {
        nextReads[conversation.id] = conversation.last_message_at;
      }
    }
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(nextReads));
      setReadTimestamps(nextReads);
      notificationCountRef.current = approvedCourseKeys.length;
      setError(null);
    } catch (storageError) {
      setError(
        storageError instanceof Error
          ? storageError.message
          : "Could not save chat notification state.",
      );
    }
  };
  const markConversationAsRead = (conversation: ChatConversation) => {
    if (!conversation.last_message_at) return;
    const nextReads = { ...readTimestamps, [conversation.id]: conversation.last_message_at };
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(nextReads));
      setReadTimestamps(nextReads);
      notificationCountRef.current =
        unreadConversations.filter(
          (item) => item.id !== conversation.id,
        ).length + approvedCourseKeys.length;
    } catch (storageError) {
      setError(
        storageError instanceof Error
          ? storageError.message
          : "Could not save chat notification state.",
      );
    }
    setOpen(false);
  };

  return (
    <div className="relative shrink-0">
      <button
        type="button"
        onClick={() => {
          unlockNotificationSound();
          setOpen((value) => !value);
          void refresh();
        }}
        aria-label={`Show chat notifications${notificationCount ? `, ${notificationCount} new` : ""}`}
        aria-expanded={open}
        aria-controls="chat-notifications-panel"
        title="Show chat notifications"
        className="relative grid h-10 w-10 place-items-center rounded-full border border-cream-300 bg-cream-50 text-green-700 transition-colors hover:bg-cream-100"
      >
        <Bell size={18} aria-hidden />
        {notificationCount > 0 && (
          <span className="absolute -right-1 -top-1 grid h-5 min-w-5 place-items-center rounded-full bg-bordo-700 px-1 text-[10px] font-bold text-white" aria-hidden>
            {notificationCount > 9 ? "9+" : notificationCount}
          </span>
        )}
      </button>

      {open && (
        <div
          id="chat-notifications-panel"
          role="dialog"
          aria-label="Chat notifications"
          className="absolute right-0 top-12 z-30 w-[min(22rem,calc(100vw-1.5rem))] overflow-hidden rounded-xl border border-cream-300 bg-white shadow-xl"
        >
          <div className="flex items-center justify-between gap-3 border-b border-cream-200 px-4 py-3">
            <div>
              <p className="text-sm font-semibold text-green-900">Chat notifications</p>
              <p className="text-xs text-ink-muted">
                {unreadConversations.length > 0 &&
                  `${unreadConversations.length} unread conversation${unreadConversations.length === 1 ? "" : "s"}`}
                {unreadConversations.length > 0 && approvedCourseKeys.length > 0 && " · "}
                {approvedCourseKeys.length > 0 &&
                  `${approvedCourseKeys.length} course key${approvedCourseKeys.length === 1 ? "" : "s"} ready`}
                {notificationCount === 0 && "You’re all caught up"}
              </p>
            </div>
            {unreadConversations.length > 0 && (
              <button
                type="button"
                onClick={markAllAsRead}
                className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-green-700 hover:bg-green-50"
              >
                <Check size={14} aria-hidden />
                Mark all read
              </button>
            )}
          </div>

          {error && (
            <p role="alert" className="border-b border-danger/30 bg-danger-bg px-4 py-2 text-xs text-danger">
              {error}
            </p>
          )}

          <div className="max-h-80 overflow-y-auto p-2">
            {!loaded ? (
              <div className="space-y-2 p-2" aria-busy="true" aria-label="Loading notifications">
                <Skeleton className="h-16 w-full" />
                <Skeleton className="h-16 w-full" />
              </div>
            ) : (
              <>
                {approvedCourseKeys.map((request) => (
                  <div
                    key={request.id}
                    className="mb-2 rounded-lg border border-green-200 bg-green-50 p-3"
                  >
                    <div className="flex items-start gap-2">
                      <KeyRound size={17} className="mt-0.5 shrink-0 text-green-700" aria-hidden />
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-semibold text-green-900">
                          Course key approved
                        </p>
                        <p className="truncate text-xs text-ink-muted">
                          {request.course_title}
                        </p>
                        <code className="mt-2 block break-all rounded bg-white px-2 py-1.5 font-mono text-sm font-bold tracking-wide text-green-900">
                          {request.access_key}
                        </code>
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void copyCourseKey(request)}
                            className="inline-flex min-h-9 items-center gap-1.5 rounded-md border border-green-700 px-2.5 text-xs font-semibold text-green-800 hover:bg-green-100"
                          >
                            {copiedKeyId === request.id ? (
                              <Check size={14} aria-hidden />
                            ) : (
                              <Clipboard size={14} aria-hidden />
                            )}
                            {copiedKeyId === request.id ? "Copied" : "Copy key"}
                          </button>
                          <Link
                            href="/student/courses"
                            onClick={() => setOpen(false)}
                            className="inline-flex min-h-9 items-center rounded-md px-2 text-xs font-semibold text-green-800 hover:bg-green-100"
                          >
                            Activate key
                          </Link>
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
                {unreadConversations.length === 0 && approvedCourseKeys.length === 0 ? (
                  <p className="px-3 py-5 text-center text-sm text-ink-muted">
                    No new chat messages.
                  </p>
                ) : null}
                {unreadConversations.length > 0 && (
                  [...unreadConversations]
                    .sort(
                      (left, right) =>
                        Date.parse(right.last_message_at ?? "") -
                        Date.parse(left.last_message_at ?? ""),
                    )
                    .map((conversation) => (
                      <Link
                        key={conversation.id}
                        href="/community-chat"
                        onClick={() => markConversationAsRead(conversation)}
                        className="flex items-start gap-3 rounded-lg px-3 py-3 transition-colors hover:bg-cream-50"
                      >
                        <span className="mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-full bg-green-50 text-green-700">
                          <MessageSquare size={17} aria-hidden />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-semibold text-green-900">
                            {conversation.title}
                          </span>
                          <span className="mt-0.5 block truncate text-xs text-ink-muted">
                            {conversation.last_message?.startsWith("e2ee:v1:")
                              ? "New encrypted message"
                              : conversation.last_message || "New chat message"}
                          </span>
                        </span>
                        <time className="shrink-0 pt-0.5 text-[10px] text-ink-muted">
                          {new Date(conversation.last_message_at ?? "").toLocaleTimeString([], {
                            hour: "numeric",
                            minute: "2-digit",
                          })}
                        </time>
                      </Link>
                    ))
                )}
              </>
            )}
          </div>

          <div className="border-t border-cream-200 px-4 py-2.5">
            <Link
              href="/community-chat"
              onClick={() => setOpen(false)}
              className="block text-center text-xs font-semibold text-green-700 hover:underline"
            >
              Open Community Chat
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
