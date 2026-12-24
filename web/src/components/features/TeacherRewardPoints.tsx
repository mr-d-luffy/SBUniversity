"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useAuth } from "@clerk/nextjs";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { api, getDevAuthToken } from "@/lib/api";

interface CourseOption {
  id: string;
  title: string;
  code: string;
}

interface StudentOption {
  id: string;
  full_name: string;
  email: string;
}

interface RewardResponse {
  points: number;
  reason: string;
}

export function TeacherRewardPoints() {
  const { getToken } = useAuth();
  const [courses, setCourses] = useState<CourseOption[]>([]);
  const [students, setStudents] = useState<StudentOption[]>([]);
  const [courseId, setCourseId] = useState("");
  const [studentId, setStudentId] = useState("");
  const [points, setPoints] = useState("5");
  const [reason, setReason] = useState("");
  const [loadingCourses, setLoadingCourses] = useState(true);
  const [loadingStudents, setLoadingStudents] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  const resolveToken = useCallback(async () => {
    let token = await getToken();
    if (!token && (process.env.NEXT_PUBLIC_DEMO_MODE === "true" || process.env.NODE_ENV === "development")) {
      token = getDevAuthToken("teacher");
    }
    return token;
  }, [getToken]);

  useEffect(() => {
    let cancelled = false;
    async function loadCourses() {
      try {
        const token = await resolveToken();
        const result = await api<CourseOption[]>("/teacher/task-courses", token ?? undefined);
        if (!cancelled) {
          setCourses(result);
          setCourseId(result[0]?.id ?? "");
        }
      } catch (loadError) {
        if (!cancelled) setError(loadError instanceof Error ? loadError.message : "Could not load courses.");
      } finally {
        if (!cancelled) setLoadingCourses(false);
      }
    }
    void loadCourses();
    return () => {
      cancelled = true;
    };
  }, [resolveToken]);

  useEffect(() => {
    if (!courseId) {
      setStudents([]);
      setStudentId("");
      return;
    }
    let cancelled = false;
    async function loadStudents() {
      setLoadingStudents(true);
      setError("");
      try {
        const token = await resolveToken();
        const result = await api<StudentOption[]>(`/teacher/courses/${courseId}/students`, token ?? undefined);
        if (!cancelled) {
          setStudents(result);
          setStudentId(result[0]?.id ?? "");
        }
      } catch (loadError) {
        if (!cancelled) setError(loadError instanceof Error ? loadError.message : "Could not load students.");
      } finally {
        if (!cancelled) setLoadingStudents(false);
      }
    }
    void loadStudents();
    return () => {
      cancelled = true;
    };
  }, [courseId, resolveToken]);

  async function awardPoints(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setSuccess("");
    setSubmitting(true);
    try {
      const token = await resolveToken();
      const reward = await api<RewardResponse>("/teacher/rewards", token ?? undefined, {
        method: "POST",
        body: JSON.stringify({
          course_id: courseId,
          student_id: studentId,
          points: Number(points),
          reason: reason.trim(),
        }),
      });
      setSuccess(`Awarded ${reward.points} reward points to ${students.find((student) => student.id === studentId)?.full_name}.`);
      setReason("");
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : "Could not award reward points.");
    } finally {
      setSubmitting(false);
    }
  }

  const disabled = loadingCourses || loadingStudents || submitting || !courseId || !studentId;

  return (
    <Card>
      <div className="mb-4">
        <h2 className="font-heading text-xl font-bold text-green-900">Reward student performance</h2>
        <p className="mt-1 text-sm text-ink-muted">
          Give up to 1,000 extra points for a student&apos;s contribution or achievement. Awards appear in rankings immediately.
        </p>
      </div>
      <form className="grid gap-4 md:grid-cols-2" onSubmit={awardPoints}>
        <label className="grid gap-1.5 text-sm font-medium text-ink">
          Course
          <select
            className="min-h-11 rounded-lg border border-cream-400 bg-white px-3"
            value={courseId}
            onChange={(event) => setCourseId(event.target.value)}
            disabled={loadingCourses || courses.length === 0}
            required
          >
            {courses.length === 0 && <option value="">No courses available</option>}
            {courses.map((course) => (
              <option key={course.id} value={course.id}>{course.code} — {course.title}</option>
            ))}
          </select>
        </label>
        <label className="grid gap-1.5 text-sm font-medium text-ink">
          Student
          <select
            className="min-h-11 rounded-lg border border-cream-400 bg-white px-3"
            value={studentId}
            onChange={(event) => setStudentId(event.target.value)}
            disabled={loadingStudents || students.length === 0}
            required
          >
            {students.length === 0 && <option value="">No enrolled students</option>}
            {students.map((student) => (
              <option key={student.id} value={student.id}>{student.full_name} ({student.email})</option>
            ))}
          </select>
        </label>
        <label className="grid gap-1.5 text-sm font-medium text-ink">
          Reward points
          <input
            className="min-h-11 rounded-lg border border-cream-400 px-3"
            type="number"
            min="1"
            max="1000"
            step="1"
            value={points}
            onChange={(event) => setPoints(event.target.value)}
            required
          />
        </label>
        <label className="grid gap-1.5 text-sm font-medium text-ink">
          Performance reason
          <input
            className="min-h-11 rounded-lg border border-cream-400 px-3"
            type="text"
            minLength={3}
            maxLength={500}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="e.g. Excellent project presentation"
            required
          />
        </label>
        <div className="md:col-span-2">
          <Button type="submit" variant="primary" disabled={disabled}>
            {submitting ? "Awarding..." : "Award reward points"}
          </Button>
        </div>
      </form>
      {error && <p className="mt-3 text-sm text-danger" role="alert">{error}</p>}
      {success && <p className="mt-3 text-sm font-medium text-green-800" role="status">{success}</p>}
    </Card>
  );
}
