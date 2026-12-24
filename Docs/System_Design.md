# System_Design.md — SiliconBrains University (HLD + LLD)

## 1. Overview
**Purpose:** SiliconBrains University is a role-based (Student/Teacher/Admin) learning platform for online exams, generated results and certificates, live ranking, notices, Community Chat, and an AI assistant (Aarsh Intelligence).

**Goals**
- Secure, server-authoritative exam lifecycle (exam → result → certificate).
- Verifiable PDFs generated in the backend and downloaded from the frontend.
- Live Top-4 leaderboard driven by **Task Points** awarded automatically on task completion, plus admin live analytics.
- Strong RBAC with hardened admin routes.
- Community Chat provides Help & Support, encrypts text and audio in the browser, and removes inactive conversation records after 48 hours.

**Non-goals (MVP):** payments, video lessons/video conferencing, proctoring, email/SMS, multi-tenancy, descriptive/coding questions. A student-scoped Flutter Android client foundation exists, but it is not feature-complete or production-ready.

## 2. Requirements
### Functional
- Clerk auth with 3 roles; admin-controlled role assignment.
- Landing, Student/Teacher dashboards, Virtual ID Card, Exam, Result, Certificate, Tasks & Task Points, Live Ranking, Notice Board, AI chat, Community Chat, planner, and live whiteboard.
- Admin: user control, progress check, live analytics, notice control.
- Result and certificate PDFs generated server-side.

### Non-functional
| Area | Target |
|---|---|
| Read API latency | p95 < 300 ms |
| Leaderboard latency | < 50 ms (Redis) |
| Exam submit | p95 < 800 ms incl. grading |
| Availability | 99.5% (MVP) |
| Scalability | 5k users, 500 concurrent exam takers |
| Security | JWT verification on protected requests, RBAC + ownership, rate limiting, audit |
| Data durability | Daily backups, PITR if available |

## 3. Assumptions & Constraints
- Backend package metadata supports Python 3.11+ (`server/pyproject.toml`). MCQ single-answer exams. No lessons: progress = published exams passed. Ranking = total Task Points (fixed per task; exam tasks auto-complete on pass, assignment tasks need teacher approval; tie-break = earliest to reach total; exam marks do not affect rank).
- Expected scale ≈ 5,000 users, ≈ 500 concurrent exam takers, < 50 req/s average, bursts ≈ 300 req/s at exam start/end. **(assumed)**
- Budget-conscious: managed services (Vercel, Supabase, Upstash-type Redis, container PaaS).
- Gemini API quota/latency are external constraints.
- Team size unspecified; modular monolith chosen to keep ops simple.

## 4. High-Level Architecture
**Style:** Modular monolith (FastAPI) behind a Next.js frontend. *Why:* single deployable, easy transactions (grading + result + certificate), low ops cost, clear module boundaries allow later extraction of AI/PDF into services.

```mermaid
flowchart LR
  U[Browser<br/>Next.js 16 + Tailwind 4] -->|Clerk session| MW[Next.js proxy<br/>authentication gate]
  MW --> U
  U -->|Bearer JWT| API[FastAPI API<br/>Python 3.13]
  API -->|verify JWT JWKS| CL[Clerk]
  CL -->|webhooks user.*| API
  API --> PG[(Supabase PostgreSQL)]
  API --> ST[(Supabase Storage<br/>PDFs, photos)]
  API --> RD[(Redis<br/>cache, ZSET, pub/sub, rate limit)]
  API --> GM[Google Gemini API]
  RD -. pub/sub .-> API
  API -. SSE .-> U
```

## 5. Component Design
| Component | Responsibility | Interfaces | Dependencies | Tech |
|---|---|---|---|---|
| Web App | UI, authentication gate, PDF download, SSE/polling clients | REST/SSE to API; Clerk SDK | API, Clerk | Next.js 16, Tailwind CSS 4 |
| Auth module | JWT verify, `get_current_user`, `require_role`, webhook sync | `deps.py`, `/webhooks/clerk` | Clerk JWKS, DB, Redis (JWKS cache) | PyJWT, svix |
| User service | Profiles, roles, status, ID card data | `/me`, `/admin/users` | DB, Clerk API | FastAPI, SQLAlchemy |
| Course service | Courses, enrollments, progress, teacher assignments | `/student/courses`, `/admin/courses/*`, `/admin/enrollments` | DB | — |
| Exam service | Exam CRUD, attempts, timer, autosave, grading | `/exams`, `/attempts` | DB, Task svc, Certificate svc | — |
| Task service | Tasks CRUD, completions, approval queue, **automatic point awarding** (same transaction), revoke | `/tasks`, `/student/points`, `/admin/tasks/*` | DB, Ranking svc, Audit svc | — |
| Result service | Results, review, PDF trigger | `/results` | DB, PDF svc, Storage | — |
| PDF service | Render result & certificate PDFs, QR codes | internal `render_result_pdf`, `render_certificate_pdf` | Storage | ReportLab, qrcode |
| Certificate service | Completion check, issue, revoke, verify | `/certificates`, `/public/verify/*` | DB, PDF svc | — |
| Ranking service | Recompute student's points → absolute ZADD, top-4, my rank, SSE broadcast, startup rebuild | `/ranking/*` | Redis, DB (`task_completions`, `student_rewards`) | redis-py |
| Notice service | Notice CRUD, audience filtering, legacy cache-key invalidation | `/notices` | DB, Redis | — |
| AI service | Prompting, safety checks, Gemini streaming, history | `/assistant/*` | Gemini, DB, Redis | google-genai |
| Analytics service | Aggregates for admin, SSE refresh | `/admin/analytics/*` | DB, Redis | — |
| Audit service | Record sensitive admin actions | internal | DB | — |
| Whiteboard service | Course session lifecycle, stroke sync, undo/clear, join, expiring chat | `/whiteboard/*` | DB, active course membership | — |
| Community Chat service | Conversations, device registration, encrypted message/audio persistence, key-envelope exchange, expiry | `/community-chat/*` | DB, object storage | WebCrypto in browser |

## 6. Data Design
### ER Diagram
```mermaid
erDiagram
  USERS ||--o| STUDENT_PROFILES : has
  USERS ||--o| TEACHER_PROFILES : has
  DEPARTMENTS ||--o{ COURSES : owns
  USERS ||--o{ COURSES : teaches
  COURSES ||--o{ COURSE_TEACHERS : assigned
  USERS ||--o{ COURSE_TEACHERS : teaches
  USERS ||--o{ ENROLLMENTS : enrolls
  COURSES ||--o{ ENROLLMENTS : has
  COURSES ||--o{ EXAMS : has
  COURSES ||--o{ TASKS : has
  EXAMS ||--o| TASKS : linked_to
  TASKS ||--o{ TASK_COMPLETIONS : records
  USERS ||--o{ TASK_COMPLETIONS : earns
  EXAMS ||--o{ QUESTIONS : contains
  QUESTIONS ||--o{ QUESTION_OPTIONS : has
  EXAMS ||--o{ EXAM_ATTEMPTS : has
  USERS ||--o{ EXAM_ATTEMPTS : takes
  EXAM_ATTEMPTS ||--o{ ATTEMPT_ANSWERS : records
  EXAM_ATTEMPTS ||--|| RESULTS : produces
  USERS ||--o{ CERTIFICATES : earns
  COURSES ||--o{ CERTIFICATES : grants
  USERS ||--o{ NOTICES : authors
  USERS ||--o{ CHAT_SESSIONS : owns
  CHAT_SESSIONS ||--o{ CHAT_MESSAGES : contains
  USERS ||--o{ COMMUNITY_CHAT_DEVICES : registers
  COMMUNITY_CONVERSATIONS ||--o{ COMMUNITY_MESSAGES : contains
  COMMUNITY_CONVERSATIONS ||--o{ COMMUNITY_CONVERSATION_KEY_ENVELOPES : stores
  COMMUNITY_CHAT_DEVICES ||--o{ COMMUNITY_CONVERSATION_KEY_ENVELOPES : receives
  USERS ||--o{ AUDIT_LOGS : acts
  COURSES ||--o{ WHITEBOARD_SESSIONS : hosts
  WHITEBOARD_SESSIONS ||--o{ WHITEBOARD_STROKES : contains
  WHITEBOARD_SESSIONS ||--o{ WHITEBOARD_MESSAGES : contains
```
(Full column-level detail in `database.md`.)

**Database choice:** PostgreSQL (Supabase) — relational integrity fits users/courses/exams/results; strong constraints, transactions for grading; managed backups.

**Caching:** Redis — leaderboard ZSETs, public stats (5 min), admin overview analytics (45 s), Clerk JWKS (1 h), and rate-limit counters. Notice writes invalidate legacy cache keys; current notice-list caching is not confirmed in code.
**Indexing:** FK indexes, `(exam_id, score DESC, time_taken_sec)`, partial index on in-progress attempts, `(student_id, status)` and unique task completion indexes on `(task_id, student_id, submission_video_id)` plus a partial `(task_id, student_id)` index for regular tasks, `(status, published_at DESC)` for notices.
**Retention:** the Community Chat sweeper deletes conversation/message database rows and key envelopes after 48 hours without a new message. Browser device and conversation keys have no application TTL. Uploaded encrypted audio objects are stored separately and are not deleted by the conversation cleanup. Do not treat other feature records or provider backups as having a common TTL; confirm their retention separately.

## 7. API Design
Base `/api/v1`, JSON, `Authorization: Bearer <Clerk JWT>`. Versioned by path (`/v1`). Errors: `{ "error": { "code", "message", "details" } }`.

**Start attempt**
```http
POST /api/v1/exams/{exam_id}/attempts
→ 201 { "attempt_id": "uuid", "expires_at": "2026-10-20T10:30:00Z",
        "questions": [ { "id": "uuid", "text": "...", "marks": 2,
                         "options": [ { "id": "uuid", "text": "..." } ] } ] }
```
**Autosave answer**
```http
PUT /api/v1/attempts/{attempt_id}/answers/{question_id}
{ "selected_option_id": "uuid" }
→ 200 { "saved": true, "server_time": "..." }
```
**Submit**
```http
POST /api/v1/attempts/{attempt_id}/submit
→ 200 { "result_id": "uuid", "score": 18, "total_marks": 20, "percentage": 90,
        "passed": true, "grade": "A+", "rank_in_exam": 2,
        "task_points_awarded": 50 }
```
**Download result PDF**
```http
GET /api/v1/results/{result_id}/pdf
→ 200 application/pdf  (Content-Disposition: attachment; filename="result-<code>.pdf")
```
**Top 4 ranking**
```http
GET /api/v1/ranking/top?scope=overall
→ 200 { "updated_at": "...", "items": [ { "rank": 1, "user_id": "uuid",
        "name": "A. Sharma", "avatar_url": "...", "points": 250, "tasks_completed": 7 } ] }
```
**Complete an assignment task (student)**
```http
POST /api/v1/tasks/{task_id}/complete   { "note": "Report attached", "url": "https://..." }
→ 202 { "completion_id": "uuid", "status": "pending_review" }
```
**Approve (teacher of that course / admin) — points awarded automatically**
```http
POST /api/v1/tasks/completions/{completion_id}/approve   { "review_note": "Good work" }
→ 200 { "status": "completed", "points_awarded": 40, "student_total_points": 290 }
```
**Student points**
```http
GET /api/v1/student/points
→ 200 { "total_points": 290, "tasks_completed": 8, "rank": 3,
        "history": [ { "task": "Lab report 2", "points": 40, "completed_at": "..." } ] }
```

**Chat (stream)**
```http
POST /api/v1/assistant/chat   { "session_id": "uuid|null", "message": "Explain normalization" }
→ 200 text/event-stream  (tokens) ; 409 if student has an active exam attempt
```
**Admin role change**
```http
PATCH /api/v1/admin/users/{id}/role   { "role": "teacher" }   (admin only)
→ 200 { "id": "uuid", "role": "teacher" }
```
**Auth:** all endpoints except `/public/*` and `/webhooks/clerk` (Svix-signed) require a valid JWT.

## 8. Key Workflows
### 8.1 Exam attempt → result → Task Points → ranking → certificate
```mermaid
sequenceDiagram
  actor S as Student
  participant W as Web
  participant A as FastAPI
  participant D as PostgreSQL
  participant R as Redis
  S->>W: Start exam
  W->>A: POST /exams/{id}/attempts
  A->>D: validate window/enrollment/attempts, insert attempt(expires_at)
  A-->>W: questions (no answers) + expires_at
  loop Each answer
    W->>A: PUT /attempts/{id}/answers/{q}
    A->>D: upsert attempt_answers (reject if expired)
  end
  S->>W: Submit (or timer ends)
  W->>A: POST /attempts/{id}/submit {answers: [...]}
  A->>D: TX: save final answer batch, grade, insert result, update progress
  Note over A,D: If passed and an exam task exists, INSERT task_completion with points in the same TX (unique per task and student)
  A->>R: after commit, recompute total from DB then ZADD lb:overall and lb:course:{id}
  A->>R: PUBLISH lb:updates (SSE pushes new Top 4)
  A->>D: completion check → insert certificate if complete
  A-->>W: result summary
  W->>A: GET /results/{id}/pdf (when requested)
  A-->>W: Generate and return PDF
```
Per-question autosaves remain available during an exam; final submission sends the latest selected answers together in one request. Result PDFs are generated on demand by the PDF endpoint rather than delaying submission.
### 8.2 Role-protected admin action
```mermaid
sequenceDiagram
  actor Ad as Admin
  participant MW as Next proxy
  participant L as App layout
  participant A as FastAPI
  participant C as Clerk
  participant D as PostgreSQL
  Ad->>MW: open /admin/users
  MW->>MW: authenticated? else redirect to sign-in
  MW->>L: continue to app route
  L->>D: load the signed-in user's database role
  L-->>Ad: render admin page only for admin role
  Ad->>A: PATCH /admin/users/{id}/role (JWT)
  A->>A: verify JWT, require_role(admin), user active
  A->>C: update publicMetadata.role
  A->>D: update users.role + insert audit_log
  A-->>Ad: 200
```
### 8.3 Aarsh Intelligence chat
```mermaid
sequenceDiagram
  actor U as User
  participant A as FastAPI
  participant R as Redis
  participant D as PostgreSQL
  participant G as Gemini
  U->>A: POST /assistant/chat
  A->>R: rate-limit check
  A->>D: active exam attempt? (student) → 409 if yes
  A->>D: load session history + own context (rank/results)
  A->>G: generate (system prompt + context + history), stream
  G-->>A: tokens
  A-->>U: SSE tokens
  A->>D: store user + model messages
```

### 8.4 Assignment task → approval → automatic points → live ranking
```mermaid
sequenceDiagram
  actor S as Student
  actor T as Teacher
  participant A as FastAPI
  participant D as PostgreSQL
  participant R as Redis
  participant W as Ranking Page (SSE)
  S->>A: POST /tasks/{id}/complete (note/url)
  A->>D: insert task_completion (pending_review)
  T->>A: POST /tasks/completions/{id}/approve
  A->>A: verify teacher owns the course
  A->>D: TX: status=completed, points_awarded=task.points, audit
  A->>D: SUM points and last completion time for student
  A->>R: ZADD lb:overall and lb:course:{id} (absolute score)
  A->>R: PUBLISH lb:updates
  R-->>A: update event
  A-->>W: SSE new Top 4
```

### 8.5 Teacher performance reward → ranking
```text
Teacher → POST /api/v1/teacher/rewards
       → validate assigned course + active student enrollment
       → insert student_rewards (points, reason, teacher, course, timestamp)
       → after commit: recompute student's points and refresh Redis ranking
```

## 9. Scalability & Performance
| Bottleneck | Mitigation |
|---|---|
| Exam start/end bursts | Stateless API replicas (2+), connection pooler (Supabase pgbouncer), lightweight autosave upserts |
| Leaderboard reads | Redis ZSET; SSE fan-out via pub/sub, throttle broadcasts to ≤ 1/2 s |
| Notice/analytics reads | Redis cache with short TTL + invalidation |
| PDF generation CPU | Generate once, cache in Storage; run in threadpool/background; certificates immutable |
| Gemini latency/quota | Streaming, per-user rate limit, timeouts, circuit breaker |
| DB growth (`attempt_answers`) | Indexes; partition by exam/year later if needed |
Load balancing: platform LB over API replicas. Queues: not needed in MVP (FastAPI BackgroundTasks); add Celery/RQ if PDF/AI load grows. Sharding not needed at target scale; Postgres read replica is the first scale-out step.

## 10. Reliability & Fault Tolerance
| Failure | Handling |
|---|---|
| Client disconnects mid-exam | Answers autosaved; timer is server-side; resume via active attempt |
| Timer expires with no submit | Lazy check on any request + periodic sweeper auto-submits (`auto_submitted`) |
| Duplicate submit | Idempotent: second call returns existing result |
| Points double-award | Unique regular-task completion `(task_id, student_id)` and playlist completion `(task_id, student_id, submission_video_id)` constraints; completion creation is idempotent |
| Redis and DB out of sync | Scores are recomputed from DB and set absolutely on score-changing events; rebuild overall scores at startup; SQL fallback when Redis is empty/unavailable |
| Redis down | Leaderboard reads fall back to SQL when Redis is empty/unavailable; rate-limited production requests return service unavailable rather than bypassing limits |
| Gemini down | Friendly error; app otherwise unaffected |
| Clerk JWKS fetch fails | Use cached JWKS; deny if none |
| Storage failure on PDF | Regenerate on demand; stream directly |
Retries: exponential backoff for Gemini/Storage (max 3). Backups: Supabase daily + PITR; restore drill before launch. Target RPO ≤ 24 h (≤ 5 min with PITR), RTO ≤ 4 h. SLA 99.5% (MVP).

## 11. Security
- **Authn:** Clerk; JWT verified (signature via JWKS, `exp`, issuer, `azp`).
- **Authz:** RBAC (`require_role`) + ownership checks; the frontend proxy authenticates protected paths, the API enforces admin roles, and sensitive writes are audited. Admin MFA is an external Clerk configuration requirement.
- **Transport/storage encryption:** production deployment must use TLS and provider-managed database/object-storage encryption; confirm private-bucket and backup settings with the deployment owner.
- **Secrets:** env/secret manager only; never `NEXT_PUBLIC_` for secrets.
- **Threats & controls**
| Threat | Control |
|---|---|
| Privilege escalation | Database-authoritative role for existing accounts; admin-only role endpoint; audit logs |
| Exam cheating via API | Server timer, no answer leakage, attempt limits, shuffle |
| IDOR on results/certs | Ownership checks in service layer |
| Points tampering / self-awarding | Points computed server-side from `tasks.points`; assignment tasks need teacher approval; completions never deleted, only revoked + audited |
| XSS in notices/chat | Render untrusted content as text, avoid raw HTML, and apply CSP |
| Prompt injection / data leak via AI | Own-data-only context, system prompt server-side, output not trusted for actions |
| Brute force / abuse | Clerk protections, Redis rate limits |
| Webhook forgery | Svix signature verification |
| CSRF | Bearer tokens (no cookie auth to API); strict CORS |
| Certificate forgery | Unique code + QR + public verify + revoke |

## 12. Infrastructure & Deployment
The deployment choices below are examples, not evidence that these services are provisioned or the application is deployed.
| Env | Web | API | DB | Redis | Clerk |
|---|---|---|---|---|---|
| Local | `next dev` | docker-compose | Supabase dev project | local Redis | dev instance |
| Staging | Vercel preview | container PaaS | Supabase staging | managed Redis | dev instance |
| Production | Vercel | container PaaS (2+ replicas) | Supabase prod | managed Redis | prod instance |
- **CI/CD:** no `.github/workflows/` directory is present in this checkout; CI checks, automatic deployments, and migration rollout automation are not established here.
- **Containers:** API Dockerfile uses `python:3.13-slim`, runs as a non-root user, and starts Uvicorn with two workers.
- **IaC:** optional Terraform later; MVP uses platform config files.
- **Monitoring/logging:** configure monitoring, structured logs, and uptime checks for the deployment; no Sentry integration is established by the current package manifests.

## 13. Observability
The following are proposed production metrics and alert targets, not evidence that monitoring or tracing is configured in this repository.
- **Metrics:** request rate/latency/error by route, exam starts/submits, task completions and points awarded, leaderboard drift (Redis vs DB), autosave failures, PDF render time, Gemini latency/error rate, Redis hit ratio, active attempts, SSE connections.
- **Logs:** structured with request ID, user ID (no PII/tokens), audit events.
- **Traces:** OpenTelemetry on API (HTTP, DB, Redis, Gemini).
- **Alerts:** 5xx > 2% for 5 min; p95 > 1 s; DB connections > 80%; Redis down; Gemini errors > 10%; sweeper lag; failed webhook syncs.

## 14. Trade-offs & Alternatives
| Decision | Options | Chosen | Rationale |
|---|---|---|---|
| Architecture | Microservices / Monolith / Serverless | Modular monolith | Simple ops, transactional grading |
| DB access | Frontend→Supabase (RLS) / Backend-only | Backend-only | Central authz, secrets safe |
| Live updates | WebSocket / SSE / Polling | SSE (+polling fallback) | One-way, simple, scalable |
| Ranking basis | Exam marks / Task Points | Task Points | Rewards completed work, automatable, transparent |
| Leaderboard | SQL query / Redis ZSET | Redis ZSET | Fast, live |
| Points update | ZINCRBY / Recompute and ZADD | Recompute and ZADD | Self-healing, safe with retries and revokes |
| PDF engine | WeasyPrint / Puppeteer / ReportLab | ReportLab | No system deps, light |
| Roles | Clerk Organizations / publicMetadata | publicMetadata + DB mirror | Simple, fast gate |
| Background work | Celery / BackgroundTasks | BackgroundTasks (MVP) | Fewer moving parts |
| AI | Direct from browser / Backend proxy | Backend proxy | Key safety, guardrails |
| Progress model | Lessons / Exams passed | Exams passed | No lesson content in scope |

## 15. Risks & Open Questions
| Risk / Question | Impact | Mitigation / Needed answer |
|---|---|---|
| Is the Task Points model OK (fixed points per task, exam tasks auto on pass, assignments approved by teacher)? | Fairness / workflow | Confirm; alternatives: score-proportional points, self-complete tasks |
| Point farming or unequal task difficulty | Integrity | Teacher approval, admin revoke, points locked after first completion |
| Certificate rule = pass all published exams? | Business logic | Confirm or define threshold |
| Who enrolls students (admin/teacher/self)? | Workflow | Assumed admin/teacher |
| Exam-day traffic spikes | Latency | Load test in Phase 13 |
| Gemini cost/quota | Cost/availability | Rate limits, quotas, monitoring |
| Whiteboard chat polling | Client network/DB load | Five-second polling, focus refresh, ten-minute message expiry |
| Cheating (no proctoring) | Integrity | Out of scope MVP; shuffle + attempt limits |
| Teacher self-registration/approval | Security | Admin-granted only |
| Data privacy/compliance (e.g., student data rules) | Legal | Review before launch |

## 16. Roadmap / Phases
- **MVP:** Phases 1–12 in `phases.md` (auth, admin basics, exams, results, certificates, ranking, AI, analytics).
- **Hardening:** testing, security review, optimization, deployment (Phases 13–15).
- **Later:** lesson content & lesson-based progress, descriptive/coding questions, proctoring, email/push notifications, ID card PDF/wallet, multilingual, parent portal. Dark mode is already present in the web styling.

## 17. Appendix
**Glossary:** *Task Points* points awarded automatically when a task is completed, used for ranking · *RBAC* role-based access control · *JWKS* JSON Web Key Set · *SSE* Server-Sent Events · *ZSET* Redis sorted set · *RLS* Row Level Security · *PITR* point-in-time recovery · *Aarsh Intelligence* the platform's Gemini-powered assistant.
**References:** Clerk docs (JWT templates, webhooks), FastAPI docs, Supabase docs (Postgres, Storage, RLS), Redis docs (sorted sets, pub/sub), Google Gemini API docs, ReportLab docs.

## 18. Implementation update (2026-11-01)
- Admin course CRUD supports multiple teachers and selected or all-active-student enrollment. `course_teachers` supplements the primary `courses.teacher_id`.
- Admin account removal is permanent in Clerk and PostgreSQL. The identity-provider deletion must succeed before the database row is removed; authored teaching content remains with a nullable author reference.
- Live whiteboards are course-scoped. Teachers control a session and its canvas; students explicitly join, can view and chat, and cannot draw. Chat messages expire after ten minutes; strokes remain with session history.
- The whiteboard client fetches chat every five seconds (down from four), reducing periodic polls from 15 to 12 per minute per active client (20% fewer) while limiting added chat freshness delay to about one second; focus/visibility refresh remains. Board stroke merge/snapshot ordering is unchanged.
- The same animated AI orb is used in the assistant page, floating launcher, and panel; `web/src/app/icon.svg` is the favicon.
- Student dashboard task completion states are fetched in one batched query for the selected tasks rather than one sequential query per task; a regression test verifies the response states and query bound.
- Performance audit follow-up: bulk teacher analytics aggregation and bound/paginate task-completion history. API p95 and query-count/load targets remain to be measured.
- Community Chat uses IndexedDB to persist device private keys and conversation keys without a TTL. The 48-hour inactivity cleanup removes conversation and message database rows and server key envelopes, but not separately stored audio objects.
