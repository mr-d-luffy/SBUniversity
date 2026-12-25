from datetime import datetime, timezone

import pytest
from httpx import AsyncClient
from sqlalchemy import select

from app.db.models.course import Course, Enrollment


@pytest.mark.asyncio
async def test_student_presence_heartbeat_updates_last_seen(client: AsyncClient, db_session):
    response = await client.post(
        "/activity/presence",
        headers={"Authorization": "Bearer dev-token-student-u_student1"},
    )

    assert response.status_code == 204
    last_seen_at = db_session.test_student1.last_seen_at
    assert last_seen_at is not None
    admin_response = await client.get(
        "/admin/users?role=student",
        headers={"Authorization": "Bearer dev-token-admin-u_admin"},
    )
    assert admin_response.status_code == 200
    student = next(
        item for item in admin_response.json()["items"]
        if item["id"] == str(db_session.test_student1.id)
    )
    assert student["last_seen_at"] is not None
    if last_seen_at.tzinfo is None:
        last_seen_at = last_seen_at.replace(tzinfo=timezone.utc)
    assert abs((datetime.now(timezone.utc) - last_seen_at).total_seconds()) < 5


@pytest.mark.asyncio
async def test_presence_heartbeat_rejects_non_student(client: AsyncClient):
    response = await client.post(
        "/activity/presence",
        headers={"Authorization": "Bearer dev-token-teacher-u_teacher"},
    )

    assert response.status_code == 403


@pytest.mark.asyncio
async def test_teacher_presence_only_lists_students_in_assigned_courses(
    client: AsyncClient, db_session
):
    db_session.add_all(
        [
            Course(
                code="OWNED",
                title="Owned Course",
                teacher_id=db_session.test_teacher.id,
            ),
            Course(
                code="OTHER",
                title="Other Course",
                teacher_id=db_session.test_admin.id,
            ),
        ]
    )
    await db_session.flush()
    courses = {
        course.code: course
        for course in (await db_session.scalars(select(Course))).all()
    }
    db_session.add_all(
        [
            Enrollment(student_id=db_session.test_student1.id, course_id=courses["OWNED"].id),
            Enrollment(student_id=db_session.test_student2.id, course_id=courses["OTHER"].id),
        ]
    )
    await db_session.commit()

    response = await client.get(
        "/teacher/students/presence",
        headers={"Authorization": "Bearer dev-token-teacher-u_teacher"},
    )

    assert response.status_code == 200
    assert [student["full_name"] for student in response.json()] == ["Student One"]
