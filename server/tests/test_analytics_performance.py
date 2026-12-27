from datetime import datetime, timedelta, timezone

import pytest
from httpx import AsyncClient
from sqlalchemy import event
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.redis import get_redis_client
from app.db.models.activity import UserActivityDay
from app.db.models import (
    CompletionStatus,
    Course,
    StudentReward,
    Task,
    TaskAssignmentScope,
    TaskCompletion,
    TaskStatus,
    TaskType,
    TaskVerification,
    User,
    UserRole,
    UserStatus,
)
from app.repositories.task_repository import TaskRepository
from app.repositories.user_repository import UserRepository
from app.services.analytics_service import AnalyticsService
from app.services.ranking_service import (
    RankingService,
    get_overall_leaderboard_key,
)


@pytest.mark.asyncio
async def test_analytics_query_counts_are_bounded_by_report_type(
    db_session: AsyncSession,
):
    for index in range(20):
        db_session.add(
            User(
                clerk_user_id=f"u_extra_student_{index}",
                email=f"extra_student_{index}@sbuniversity.edu",
                full_name=f"Extra Student {index}",
                role=UserRole.STUDENT,
                status=UserStatus.ACTIVE,
            )
        )
    await db_session.flush()

    statement_count = 0

    def count_statement(*_args):
        nonlocal statement_count
        statement_count += 1

    event.listen(db_session.bind.sync_engine, "before_cursor_execute", count_statement)
    try:
        service = AnalyticsService(db_session)

        statement_count = 0
        overview = await service.get_overview_analytics()
        assert statement_count == 1
        assert overview.total_students == 22

        statement_count = 0
        teachers = await service.get_teacher_analytics()
        assert statement_count <= 6
        assert len(teachers) == 1

        statement_count = 0
        students = await service.get_student_analytics(limit=50)
        assert statement_count <= 6
        assert len(students) == 22

        statement_count = 0
        await service.get_public_stats()
        assert statement_count == 1
    finally:
        event.remove(db_session.bind.sync_engine, "before_cursor_execute", count_statement)


@pytest.mark.asyncio
async def test_leaderboard_hydrates_cached_students_with_one_query(
    db_session: AsyncSession,
):
    course = Course(
        code="RANK-TEST",
        title="Ranking Test",
        teacher_id=db_session.test_teacher.id,
    )
    task = Task(
        course=course,
        created_by=db_session.test_teacher.id,
        type=TaskType.ASSIGNMENT,
        title="Completed task",
        points=80,
        verification=TaskVerification.TEACHER_APPROVAL,
        assignment_scope=TaskAssignmentScope.ALL_STUDENTS,
        status=TaskStatus.ACTIVE,
    )
    completed_at = datetime.now(timezone.utc)
    db_session.add_all(
        [
            task,
            TaskCompletion(
                task=task,
                student_id=db_session.test_student1.id,
                status=CompletionStatus.COMPLETED,
                points_awarded=80,
                completed_at=completed_at,
            ),
            TaskCompletion(
                task=task,
                student_id=db_session.test_student2.id,
                status=CompletionStatus.COMPLETED,
                points_awarded=40,
                completed_at=completed_at,
            ),
            UserActivityDay(
                user_id=db_session.test_student1.id,
                activity_date=datetime.now(timezone.utc).date(),
                active_seconds=600,
            ),
        ]
    )
    await db_session.flush()

    redis = await get_redis_client()
    await redis.zadd(
        get_overall_leaderboard_key(),
        {
            str(db_session.test_student1.id): 80,
            str(db_session.test_student2.id): 40,
        },
    )
    statement_count = 0

    def count_statement(*_args):
        nonlocal statement_count
        statement_count += 1

    event.listen(
        db_session.bind.sync_engine,
        "before_cursor_execute",
        count_statement,
    )
    try:
        response = await RankingService(db_session).get_top_students(limit=2)
    finally:
        event.remove(
            db_session.bind.sync_engine,
            "before_cursor_execute",
            count_statement,
        )

    assert statement_count == 1
    assert [item.points for item in response.items] == [80, 40]
    assert [item.tasks_completed for item in response.items] == [1, 1]
    assert [item.portal_time_seconds for item in response.items] == [600, 0]
    assert await RankingService(db_session).get_student_ranks(
        [db_session.test_student1.id, db_session.test_student2.id]
    ) == {
        db_session.test_student1.id: 1,
        db_session.test_student2.id: 2,
    }


@pytest.mark.asyncio
async def test_student_code_generation_reads_only_codes_for_requested_year(
    db_session: AsyncSession,
):
    statement_count = 0

    def count_statement(*_args):
        nonlocal statement_count
        statement_count += 1

    event.listen(
        db_session.bind.sync_engine,
        "before_cursor_execute",
        count_statement,
    )
    try:
        student_code = await UserRepository(db_session).next_student_code(2026)
    finally:
        event.remove(
            db_session.bind.sync_engine,
            "before_cursor_execute",
            count_statement,
        )

    assert statement_count == 1
    assert student_code == "SBU-2026-0003"


@pytest.mark.asyncio
async def test_monthly_ranking_excludes_previous_month_points(
    db_session: AsyncSession,
):
    month_start = TaskRepository.current_month_start()
    course = Course(
        code="MONTHLY-RANK",
        title="Monthly Ranking",
        teacher_id=db_session.test_teacher.id,
    )
    old_task = Task(
        course=course,
        created_by=db_session.test_teacher.id,
        type=TaskType.ASSIGNMENT,
        title="Prior month assignment",
        points=100,
        verification=TaskVerification.TEACHER_APPROVAL,
        assignment_scope=TaskAssignmentScope.ALL_STUDENTS,
        status=TaskStatus.ACTIVE,
    )
    current_task_one = Task(
        course=course,
        created_by=db_session.test_teacher.id,
        type=TaskType.ASSIGNMENT,
        title="Current assignment one",
        points=100,
        verification=TaskVerification.TEACHER_APPROVAL,
        assignment_scope=TaskAssignmentScope.ALL_STUDENTS,
        status=TaskStatus.ACTIVE,
    )
    current_task_two = Task(
        course=course,
        created_by=db_session.test_teacher.id,
        type=TaskType.ASSIGNMENT,
        title="Current assignment two",
        points=100,
        verification=TaskVerification.TEACHER_APPROVAL,
        assignment_scope=TaskAssignmentScope.ALL_STUDENTS,
        status=TaskStatus.ACTIVE,
    )
    db_session.add_all([old_task, current_task_one, current_task_two])
    await db_session.flush()
    db_session.add_all(
        [
            TaskCompletion(
                task_id=old_task.id,
                student_id=db_session.test_student1.id,
                status=CompletionStatus.COMPLETED,
                points_awarded=90,
                completed_at=month_start - timedelta(seconds=1),
            ),
            TaskCompletion(
                task_id=current_task_one.id,
                student_id=db_session.test_student1.id,
                status=CompletionStatus.COMPLETED,
                points_awarded=10,
                completed_at=month_start + timedelta(seconds=1),
            ),
            TaskCompletion(
                task_id=current_task_two.id,
                student_id=db_session.test_student2.id,
                status=CompletionStatus.COMPLETED,
                points_awarded=20,
                completed_at=month_start + timedelta(seconds=2),
            ),
            StudentReward(
                student_id=db_session.test_student1.id,
                course_id=course.id,
                points=100,
                reason="Prior month reward",
                created_at=month_start - timedelta(seconds=1),
            ),
            StudentReward(
                student_id=db_session.test_student1.id,
                course_id=course.id,
                points=5,
                reason="This month reward",
                created_at=month_start + timedelta(seconds=3),
            ),
            UserActivityDay(
                user_id=db_session.test_student1.id,
                activity_date=datetime.now(timezone.utc).date(),
                active_seconds=360,
            ),
        ]
    )
    await db_session.flush()

    repository = TaskRepository(db_session)
    summary = await repository.get_student_points_summary(
        db_session.test_student1.id, since=month_start
    )
    assert summary[:2] == (15, 1)
    assert summary[2].replace(tzinfo=timezone.utc) == month_start + timedelta(seconds=3)

    redis = await get_redis_client()
    leaderboard_key = get_overall_leaderboard_key()
    await redis.delete(leaderboard_key)
    statement_count = 0

    def count_statement(*_args):
        nonlocal statement_count
        statement_count += 1

    event.listen(db_session.bind.sync_engine, "before_cursor_execute", count_statement)
    try:
        leaderboard = await RankingService(db_session).get_top_students(limit=2)
    finally:
        event.remove(
            db_session.bind.sync_engine,
            "before_cursor_execute",
            count_statement,
        )

    assert statement_count == 1
    assert [item.student_id for item in leaderboard.items] == [
        db_session.test_student2.id,
        db_session.test_student1.id,
    ]
    assert [item.points for item in leaderboard.items] == [20, 15]
    assert [item.portal_time_seconds for item in leaderboard.items] == [0, 360]
    assert leaderboard_key.endswith(month_start.strftime("%Y-%m"))


@pytest.mark.asyncio
async def test_deactivated_student_is_removed_from_monthly_leaderboard(
    db_session: AsyncSession,
):
    redis = await get_redis_client()
    leaderboard_key = get_overall_leaderboard_key()
    student_id = str(db_session.test_student1.id)
    await redis.zadd(leaderboard_key, {student_id: 50})

    db_session.test_student1.status = UserStatus.SUSPENDED
    await db_session.commit()
    await RankingService(db_session).refresh_student(db_session.test_student1.id)

    assert await redis.zscore(leaderboard_key, student_id) is None


@pytest.mark.asyncio
async def test_admin_progress_batches_student_points_queries(
    client: AsyncClient,
    db_session: AsyncSession,
):
    for index in range(20):
        db_session.add(
            User(
                clerk_user_id=f"u_progress_student_{index}",
                email=f"progress_student_{index}@sbuniversity.edu",
                full_name=f"Progress Student {index}",
                role=UserRole.STUDENT,
                status=UserStatus.ACTIVE,
            )
        )
    await db_session.flush()

    statement_count = 0

    def count_statement(*_args):
        nonlocal statement_count
        statement_count += 1

    event.listen(db_session.bind.sync_engine, "before_cursor_execute", count_statement)
    try:
        response = await client.get(
            "/admin/progress/students?page_size=100",
            headers={"Authorization": "Bearer dev-token-admin-u_admin"},
        )
    finally:
        event.remove(db_session.bind.sync_engine, "before_cursor_execute", count_statement)

    assert response.status_code == 200, response.text
    assert len(response.json()["items"]) == 22
    assert statement_count <= 10
