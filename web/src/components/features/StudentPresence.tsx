"use client";

import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@clerk/nextjs";
import { UsersRound } from "lucide-react";
import { Card } from "@/components/ui/Card";
import { api, getDevAuthToken } from "@/lib/api";
import { Skeleton } from "@/components/ui/Skeleton";

interface StudentPresenceRecord {
  id: string;
  full_name: string;
  email: string;
  last_seen_at: string | null;
}

function isOnline(lastSeenAt: string | null): boolean {
  return lastSeenAt !== null && Date.now() - Date.parse(lastSeenAt) <= 90_000;
}

export function StudentPresence() {
  const { getToken } = useAuth();
  const [students, setStudents] = useState<StudentPresenceRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const loadStudents = useCallback(async () => {
    try {
      let token = await getToken();
      if (!token && (process.env.NEXT_PUBLIC_DEMO_MODE === "true" || process.env.NODE_ENV === "development")) {
        token = getDevAuthToken("teacher");
      }
      const result = await api<StudentPresenceRecord[]>("/teacher/students/presence", token ?? undefined);
      setStudents(result);
      setError("");
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Could not load student presence.");
    } finally {
      setLoading(false);
    }
  }, [getToken]);

  useEffect(() => {
    void loadStudents();
    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") void loadStudents();
    }, 30_000);
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void loadStudents();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [loadStudents]);

  const onlineCount = students.filter((student) => isOnline(student.last_seen_at)).length;

  return (
    <Card className="p-4 sm:p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <UsersRound size={18} className="shrink-0 text-green-700" aria-hidden />
          <div className="min-w-0">
            <h2 className="font-heading text-base font-bold text-green-900">Student presence</h2>
            <p className="text-xs text-ink-muted">Students enrolled in your assigned courses</p>
          </div>
        </div>
        {!loading && (
          <span className="rounded-full bg-green-50 px-2.5 py-1 text-xs font-semibold text-green-800">
            {onlineCount} online
          </span>
        )}
      </div>

      {loading ? (
        <div className="space-y-2" aria-busy="true" aria-label="Loading student presence">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      ) : error ? (
        <p role="alert" className="rounded-lg bg-danger-bg p-3 text-sm text-danger">{error}</p>
      ) : students.length === 0 ? (
        <p className="rounded-lg bg-cream-50 px-3 py-5 text-center text-sm text-ink-muted">
          No students are enrolled in your assigned courses yet.
        </p>
      ) : (
        <ul className="grid max-h-80 gap-2 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
          {students.map((student) => {
            const online = isOnline(student.last_seen_at);
            return (
              <li key={student.id} className="flex min-w-0 items-center gap-3 rounded-lg border border-cream-200 bg-cream-50/60 p-3">
                <span
                  className={`h-2.5 w-2.5 shrink-0 rounded-full ${online ? "bg-presence-online" : "bg-presence-offline"}`}
                  aria-label={online ? "Online" : "Offline"}
                  title={online ? "Online" : "Offline"}
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-green-900">{student.full_name}</p>
                  <p className="truncate text-xs text-ink-muted">{student.email}</p>
                </div>
                <span className={`shrink-0 text-xs font-medium ${online ? "text-green-700" : "text-red-700"}`}>
                  {online ? "Online" : "Offline"}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
