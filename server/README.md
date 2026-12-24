# SiliconBrains University Backend (FastAPI + Supabase + Redis)

Backend API for the **SiliconBrains University** platform.

---

## 🏛 Architecture Overview

- **Framework:** FastAPI, Python 3.11+ (`pyproject.toml`), Pydantic v2
- **Database:** Supabase PostgreSQL with SQLAlchemy 2 (async) & `asyncpg`
- **Real-Time & Cache:** Redis (Task Points leaderboard sorted sets, live SSE updates, caching, rate limiting)
- **Authentication:** Clerk JWT verification via JWKS (cached) with RBAC (`student`, `teacher`, `admin`)
- **Webhooks:** Clerk Webhook synchronization with Svix signature verification
- **Document Generation:** Backend ReportLab PDF engine (official Result statements & Certificates with QR codes)
- **AI Assistant:** Aarsh Intelligence (Google Gemini) with anti-cheat live exam guardrails
- **Live classroom:** Course-scoped whiteboard sessions, persisted strokes, and expiring class chat
- **Community Chat:** Help & Support and end-to-end encrypted text and voice messages; WebCrypto keys are retained in browser IndexedDB, while inactive conversation records are cleaned up after 48 hours
- **Admin controls:** Course CRUD, multiple course teachers, selected student enrollment, and permanent account deletion
- **Course access:** Published courses are locked for students until an admin-approved one-time key is activated. Students request a key after payment; activation grants permanent access. Admins and assigned teachers can update price and discount.
- **Security:** Supabase RLS is configured in the SQL bootstrap as defense-in-depth; API authorization and ownership checks are the application boundary. Verify deployed database policies separately.

---

## 📁 Project Structure

```
server/
├── app/
│   ├── main.py                     # FastAPI application, lifespan, CORS, exception handlers
│   ├── core/
│   │   ├── config.py                # Environment configuration (pydantic-settings)
│   │   ├── logging.py               # Structured logging
│   │   ├── redis.py                 # Async Redis client with in-memory fallback
│   │   ├── security.py              # Clerk JWT verification via JWKS
│   │   ├── rate_limit.py            # Sliding window rate limiter
│   │   └── deps.py                  # Dependencies (auth, RBAC, DB session)
│   ├── db/
│   │   ├── base.py                  # SQLAlchemy DeclarativeBase
│   │   ├── session.py               # Async engine and sessionmaker
│   │   └── models/                  # SQLAlchemy 2.0 ORM models
│   │       ├── user.py              # User, Department, StudentProfile, TeacherProfile
│   │       ├── course.py            # Course pricing, enrollments, key requests, and lifetime unlocks
│   │       ├── exam.py              # Exam, Question, QuestionOption, ExamAttempt, AttemptAnswer
│   │       ├── result.py            # Result
│   │       ├── certificate.py       # Certificate
│   │       ├── task.py              # Task, TaskCompletion (task points engine)
│   │       ├── reward.py            # Teacher-awarded student performance points
│   │       ├── notice.py            # Notice
│   │       ├── chat.py              # AI chat, community conversations, devices, and key envelopes
│   │       └── audit.py             # AuditLog
│   ├── schemas/                     # Pydantic v2 validation models
│   ├── repositories/                # Domain data access layers
│   ├── services/                    # Business logic services
│   │   ├── exam_service.py          # Exam attempts, timer, grading, automatic task completion
│   │   ├── task_service.py          # Task points awarding, approval queue, admin revoke
│   │   ├── ranking_service.py       # Live Top 4 Redis leaderboard & SSE broadcast
│   │   ├── certificate_service.py   # Course completion check, issuance, verification
│   │   ├── pdf_service.py           # ReportLab branded result & certificate PDFs
│   │   ├── ai_service.py            # Gemini assistant (Aarsh Intelligence)
│   │   ├── notice_service.py        # Scoped notice delivery & caching
│   │   ├── user_service.py          # Profiles, Virtual ID card, role sync
│   │   ├── course_service.py        # Courses, pricing, and enrollments
│   │   ├── course_access_service.py # Key requests, admin review, and key activation
│   │   └── analytics_service.py     # Real-time analytics & SSE stream
│   └── api/v1/                      # REST endpoints (/api/v1)
│       ├── public.py                # Public stats & QR verification
│       ├── auth_webhooks.py         # Clerk webhook sync (Svix)
│       ├── me.py                    # Current user profile & ID photo
│       ├── student.py               # Student dashboard, ID card, points
│       ├── teacher.py               # Teacher dashboard, course results
│       ├── exams.py                 # Exam management, runner, autosave, submit
│       ├── results.py               # Exam results and PDF downloads
│       ├── certificates.py          # Certificates and PDF downloads
│       ├── tasks.py                 # Tasks, reviews, approvals
│       ├── ranking.py               # Top 4 live leaderboard & SSE stream
│       ├── notices.py               # Notice board
│       ├── assistant.py             # Aarsh Intelligence streaming chat
│       ├── community_chat.py        # Encrypted community conversations, devices, and key envelopes
│       ├── whiteboard.py            # Course-scoped live whiteboard
│       ├── planner.py               # Personal planner
│       ├── activity.py              # User activity tracking
│       ├── security.py              # Security event feed
│       └── admin/                   # Admin panel (users, progress, analytics, notices, audit, security)
├── migrations/                      # Alembic migrations
├── scripts/
│   ├── schema.sql                   # Supabase migration SQL schema
│   └── seed.py                      # Database seeder (20 students, 4 courses, exams, tasks)
├── tests/                           # Pytest test suite (auth, exams, ranking, certificates, pdf)
├── supabase_migration.sql           # Legacy manual Supabase bootstrap; newer Alembic revisions may be required
├── Dockerfile                       # Multi-stage production container
├── docker-compose.yml               # Local container stack with Redis
├── requirements.txt
└── pyproject.toml
```

---

## 🚀 Getting Started

### 1. Environment Configuration

Copy `.env.example` to `.env`:
```bash
cp .env.example .env
```

Fill in your connection details:
- `DATABASE_URL`: Supabase connection string (`postgresql+asyncpg://...`)
- `CLERK_SECRET_KEY` & `CLERK_JWKS_URL`: Clerk authentication keys
- `REDIS_URL`: Redis connection URL (`redis://localhost:6379/0` or Upstash)
- `GEMINI_API_KEY`: Google Gemini API key for Aarsh Intelligence

The database pool is per Uvicorn worker. Defaults are `DB_POOL_SIZE=3` and
`DB_MAX_OVERFLOW=0`; with the Dockerfile's two workers, one API instance can
open up to six application connections. Keep the sum across all app instances
below the database/pooler's connection limit, leaving capacity for migrations,
administrative connections, and other services. For a Supabase session pooler
with a 15-client limit, do not set `DB_POOL_SIZE=15` per worker; a practical
starting point is `DB_POOL_SIZE=3` and `DB_MAX_OVERFLOW=0`, then tune against
observed concurrency and the number of workers/instances.

PostgreSQL connection attempts and pool checkouts are bounded to five seconds,
and the initial leaderboard warm-up runs after the API starts accepting requests.
If `/health` reports `database: disconnected`, verify that `DATABASE_URL` points
to a reachable database. If a Supabase direct hostname does not resolve from
your network, use the project's session-pooler connection string. Admin API
requests still require a working database.

### 2. Supabase Migration

#### New or Alembic-tracked database

Use Alembic for a fresh database and for databases already tracked by Alembic.
The SQL bootstrap is a legacy manual schema setup and does not include every
current revision (including the Community Chat E2EE, course key, and retention schemas).
```bash
alembic upgrade head
```
Run the command from the `server/` directory with the intended database
configured in `DATABASE_URL`. The current Alembic head in this checkout is
`022_youtube_playlist_tasks`; this applies all revisions after the database's
recorded revision.

#### Existing database created from the SQL bootstrap

Do not rerun the full bootstrap or run Alembic against an untracked schema without
first reconciling its actual revision and schema. The bootstrap does not include
all later migrations; plan and validate the upgrade from that database to the
current Alembic head before using features that require those changes.

### 3. Seed Sample Data (Development/Staging)

```bash
python scripts/seed.py
```
This populates:
- 3 Departments (CS, AI, EE)
- 1 Admin (`admin@sbuniversity.edu`)
- 3 Teachers (`meera.iyer@...`, `rajesh.patel@...`, `ananya.das@...`)
- 20 Students with virtual student codes (`SBU-2026-0001` to `0020`)
- 4 Courses with published exams and 10 MCQs each
- Tasks and completed Task Points populating the Live Top 4 leaderboard
- Notices and issued certificates

### 4. Running the Server

From the repository root, start the local SiliconBrains University API on port `8010`:
```bash
./scripts/run-local-backend.sh
```
The launcher uses `server/.venv`, changes into `server/` before importing `app.main`,
and avoids the common module collision with other installed projects also named `app`.
Set `SBUNIVERSITY_API_PORT` to use a different local port. The web development server
proxies local API calls to `http://127.0.0.1:8010/api/v1`; override that target with
`LOCAL_API_PROXY_TARGET` if the API is on another local port.

Using Docker:
```bash
docker-compose up --build
```

---

## 🏆 Key Features & Business Rules

1. **Task Points Live Ranking:**
   - Students earn Task Points automatically upon passing an exam task or upon teacher approval of an assignment task.
   - Leaderboard score: `points + (1.0 - epoch_seconds / 1e10)` (tie-break: earliest completion ranks higher).
   - Redis sorted sets (`lb:overall` and `lb:course:{id}`) update in real-time, publishing events to `/api/v1/ranking/stream` (SSE).

2. **Exam Lifecycle & Anti-Cheat:**
   - Server-authoritative timer (`expires_at`).
   - Correct answers are **never** returned before submission.
   - Background sweeper auto-submits expired attempts.
   - Aarsh Intelligence AI **blocks** assistance if the student has an active exam attempt.

3. **Verifiable Certificates & Result Statements:**
   - When a student passes all published exams of a course, a Certificate is automatically issued with a unique code (e.g., `SBU-CERT-7F3K9Q2M`).
   - Official ReportLab PDFs generated server-side using the institutional brand palette (Bordo `#6C151E`, Green `#0F3D3A`, Cream `#F5DABF`).
   - Public QR verification at `/api/v1/public/verify/certificate/{code}` and `/api/v1/public/verify/student/{qr_token}`.

4. **Admin course and account control:**
   - Admins can create, update, and permanently delete courses; assign several teachers; and enroll selected or all active students.
   - Permanent account deletion removes the Clerk identity before deleting the database user. `CLERK_SECRET_KEY` is required; the API refuses to remove the database account if identity-provider deletion fails.
   - Assigned teachers, the current admin, and the last active admin are protected from unsafe deletion/demotion.

5. **Live classroom:**
   - Assigned teachers/admins manage course sessions; enrolled students join to view and chat.
   - Chat expires after ten minutes; board strokes are retained with the session.

6. **Community Chat end-to-end encryption:**
   - WebCrypto encrypts message text and recorded audio in the browser with per-conversation AES-GCM keys. Device public keys are registered with the API; conversation keys are wrapped for participant devices and stored as encrypted envelopes.
   - The device private key and conversation keys are retained in IndexedDB with no application TTL. They can be lost when browser storage is cleared or the device/browser profile changes; a new device needs an existing device with access to provision its keys.
   - The API and storage receive ciphertext, key envelopes, public keys, and conversation metadata, not message plaintext. Conversation/message database records and their key envelopes are removed after 48 hours without a new message. The expiry job does not itself remove uploaded audio objects from external object storage; deployment retention for those objects must be verified separately.
   - This describes the current implementation, not an independently audited cryptographic guarantee.

---

## 🧪 Running Tests

```bash
pytest tests
```
