import pytest
from app.db.models import Course, Enrollment, EnrollmentStatus
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession


@pytest.mark.asyncio
async def test_teacher_reward_points_update_student_totals_and_ranking(
    client: AsyncClient,
    db_session: AsyncSession,
):
    course = Course(
        code="REWARD-101",
        title="Reward Points",
        teacher_id=db_session.test_teacher.id,
        is_published=True,
    )
    db_session.add(course)
    await db_session.flush()
    db_session.add(
        Enrollment(
            student_id=db_session.test_student1.id,
            course_id=course.id,
            status=EnrollmentStatus.ACTIVE,
        )
    )
    await db_session.commit()

    response = await client.post(
        "/teacher/rewards",
        json={
            "course_id": str(course.id),
            "student_id": str(db_session.test_student1.id),
            "points": 17,
            "reason": "Excellent project presentation",
        },
        headers={"Authorization": "Bearer dev-token-teacher-u_teacher"},
    )

    assert response.status_code == 201
    assert response.json()["points"] == 17
    assert response.json()["reason"] == "Excellent project presentation"

    points = await client.get(
        "/student/points",
        headers={"Authorization": "Bearer dev-token-student-u_student1"},
    )
    assert points.status_code == 200
    assert points.json()["total_points"] == 17
    assert points.json()["tasks_completed"] == 0

    leaderboard = await client.get(
        "/ranking/top",
        headers={"Authorization": "Bearer dev-token-student-u_student1"},
    )
    assert leaderboard.status_code == 200
    assert leaderboard.json()["items"][0]["student_id"] == str(db_session.test_student1.id)
    assert leaderboard.json()["items"][0]["points"] == 17

    analytics = await client.get(
        "/admin/analytics/students",
        headers={"Authorization": "Bearer dev-token-admin-u_admin"},
    )
    assert analytics.status_code == 200
    student_analytics = next(
        item
        for item in analytics.json()
        if item["student_id"] == str(db_session.test_student1.id)
    )
    assert student_analytics["total_points"] == 17
    assert student_analytics["tasks_completed"] == 0

    missing_enrollment = await client.post(
        "/teacher/rewards",
        json={
            "course_id": str(course.id),
            "student_id": str(db_session.test_student2.id),
            "points": 5,
            "reason": "Great teamwork",
        },
        headers={"Authorization": "Bearer dev-token-teacher-u_teacher"},
    )
    assert missing_enrollment.status_code == 404
