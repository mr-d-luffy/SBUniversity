import uuid
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_current_user, require_role
from app.db.models.course import Course, CourseTeacher, EnrollmentStatus
from app.db.models.task import (
    CompletionStatus,
    TaskCompletion,
    TaskResourceType,
    TaskRecipient,
)
from app.db.models.user import User, UserRole
from app.db.session import get_db
from app.repositories.course_repository import CourseRepository
from app.repositories.task_repository import TaskRepository
from app.schemas.task import (
    TaskCompleteRequest,
    TaskCompletionResponse,
    TaskCreate,
    TaskResponse,
    TaskReviewRequest,
    TaskUpdate,
    TaskVideoProgressRequest,
    TaskVideoProgressResponse,
    TaskPlaylistVideoState,
)
from app.services.course_access_service import is_course_unlocked, unlocked_course_ids
from app.services.task_service import TaskService

router = APIRouter(prefix="/tasks", tags=["Tasks"])


@router.get("", response_model=List[TaskResponse])
async def list_tasks(
    course_id: Optional[uuid.UUID] = None,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    repo = TaskRepository(db)
    course_repo = CourseRepository(db)

    if current_user.role == UserRole.STUDENT:
        enrollments = await course_repo.list_student_enrollments(current_user.id)
        unlocked_ids = await unlocked_course_ids(db, current_user.id)
        enrolled_ids = [
            e.course_id
            for e in enrollments
            if e.status == EnrollmentStatus.ACTIVE and e.course_id in unlocked_ids
        ]
        completed_only = False
        if course_id is not None and course_id not in unlocked_ids:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, detail="Course not found"
            )
        if course_id is not None and course_id not in enrolled_ids:
            completed_only = await repo.student_has_completed_tasks_in_course(
                current_user.id, course_id
            )
            if not completed_only:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND, detail="Course not found"
                )
        filtered_tasks = await repo.list_student_tasks(
            current_user.id, enrolled_ids, course_id, completed_only=completed_only
        )
        filtered_tasks = [
            task for task in filtered_tasks if task.course_id in unlocked_ids
        ]

        # Attach student's completion status
        completions = await repo.list_student_completions(current_user.id)
        comp_map = {
            c.task_id: c for c in completions if c.submission_video_id is None
        }
        progress_rows = await repo.list_student_video_progress(
            current_user.id, [task.id for task in filtered_tasks]
        )
        progress_map = {progress.task_id: progress.progress_percent for progress in progress_rows}
        playlist_task_ids = [
            task.id
            for task in filtered_tasks
            if task.resource_type == TaskResourceType.PLAYLIST
        ]
        playlist_progress_rows = await repo.list_student_playlist_video_progress(
            current_user.id, playlist_task_ids
        )
        playlist_progress_map: dict[uuid.UUID, dict[str, TaskPlaylistVideoState]] = {}
        for progress in playlist_progress_rows:
            playlist_progress_map.setdefault(progress.task_id, {})[progress.video_id] = (
                TaskPlaylistVideoState(
                    video_id=progress.video_id,
                    progress_percent=progress.progress_percent,
                )
            )
        playlist_completion_map: dict[
            uuid.UUID, dict[str, TaskCompletion]
        ] = {}
        for completion in completions:
            if (
                completion.submission_video_id
                and completion.task_id in playlist_task_ids
            ):
                playlist_completion_map.setdefault(completion.task_id, {})[
                    completion.submission_video_id
                ] = completion

        result = []
        for t in filtered_tasks:
            t_resp = TaskResponse.model_validate(t)
            t_resp.course_title = t.course.title if t.course else "Course"
            if t.id in progress_map:
                t_resp.my_video_progress = progress_map[t.id]
            if t.resource_type == TaskResourceType.PLAYLIST:
                video_states = playlist_progress_map.setdefault(t.id, {})
                for video_id, completion in playlist_completion_map.get(t.id, {}).items():
                    state = video_states.setdefault(
                        video_id, TaskPlaylistVideoState(video_id=video_id)
                    )
                    state.completion_id = completion.id
                    state.status = completion.status
                    state.points_earned = (
                        completion.points_awarded
                        if completion.status == CompletionStatus.COMPLETED
                        else 0
                    )
                t_resp.my_playlist_progress = sorted(
                    video_states.values(), key=lambda state: state.video_id
                )
                t_resp.points_earned = sum(
                    state.points_earned for state in t_resp.my_playlist_progress
                )
            else:
                comp = comp_map.get(t.id)
                if comp:
                    t_resp.my_completion_id = comp.id
                    t_resp.my_status = comp.status
                    t_resp.points_earned = comp.points_awarded if comp.status == CompletionStatus.COMPLETED else 0
                else:
                    t_resp.my_status = None
                    t_resp.points_earned = 0
            result.append(t_resp)
        return result

    elif current_user.role == UserRole.TEACHER:
        # Show tasks created by this teacher, including cross-course assignments.
        courses_stmt = select(Course.id).where(
            or_(
                Course.teacher_id == current_user.id,
                Course.teacher_assignments.any(
                    CourseTeacher.teacher_id == current_user.id
                ),
            )
        )
        teacher_c_ids = (await db.execute(courses_stmt)).scalars().all()
        tasks, _ = await repo.list_tasks(course_id=course_id)
        filtered_tasks = [
            t for t in tasks if t.course_id in teacher_c_ids or t.created_by == current_user.id
        ]
        recipient_map: dict[uuid.UUID, list[uuid.UUID]] = {}
        if filtered_tasks:
            recipient_rows = (await db.execute(
                select(TaskRecipient.task_id, TaskRecipient.student_id).where(
                    TaskRecipient.task_id.in_([task.id for task in filtered_tasks])
                )
            )).all()
            for task_id, student_id in recipient_rows:
                recipient_map.setdefault(task_id, []).append(student_id)
        res = []
        for t in filtered_tasks:
            t_resp = TaskResponse.model_validate(t)
            t_resp.course_title = t.course.title if t.course else "Course"
            t_resp.target_student_ids = recipient_map.get(t.id, [])
            res.append(t_resp)
        return res

    else:
        # Admin
        tasks, _ = await repo.list_tasks(course_id=course_id)
        res = []
        for t in tasks:
            t_resp = TaskResponse.model_validate(t)
            t_resp.course_title = t.course.title if t.course else "Course"
            res.append(t_resp)
        return res


@router.get("/reviews", response_model=List[TaskCompletionResponse])
async def list_pending_reviews(
    current_user: User = Depends(require_role([UserRole.TEACHER, UserRole.ADMIN])),
    db: AsyncSession = Depends(get_db),
):
    repo = TaskRepository(db)
    course_ids = None
    if current_user.role == UserRole.TEACHER:
        courses_stmt = select(Course.id).where(
            or_(
                Course.teacher_id == current_user.id,
                Course.teacher_assignments.any(
                    CourseTeacher.teacher_id == current_user.id
                ),
            )
        )
        course_ids = list((await db.execute(courses_stmt)).scalars().all())
        completions = await repo.list_pending_reviews(
            course_ids=course_ids,
            created_by=current_user.id,
        )
    else:
        completions = await repo.list_pending_reviews()

    res = []
    for c in completions:
        cr = TaskCompletionResponse.model_validate(c)
        cr.student_name = c.student.full_name if c.student else "Student"
        cr.task_title = c.task.title if c.task else "Task"
        cr.course_title = c.task.course.title if c.task and c.task.course else "Course"
        cr.course_id = c.task.course_id if c.task else None
        cr.points_available = c.task.points if c.task else c.points_awarded
        res.append(cr)
    return res


@router.get("/{task_id}", response_model=TaskResponse)
async def get_task_detail(
    task_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    repo = TaskRepository(db)
    task = await repo.get_by_id(task_id)
    if not task:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Task not found")

    if current_user.role == UserRole.STUDENT:
        service = TaskService(db)
        completion = await repo.get_completion(task.id, current_user.id)
        if (
            not await is_course_unlocked(db, current_user.id, task.course_id)
            or (
                not await service.student_can_access_task(task, current_user.id)
            and (not completion or completion.status != CompletionStatus.COMPLETED)
            )
        ):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Task not found")
    else:
        completion = None

    t_resp = TaskResponse.model_validate(task)
    t_resp.course_title = task.course.title if task.course else "Course"

    if current_user.role in {UserRole.TEACHER, UserRole.ADMIN}:
        t_resp.target_student_ids = list((await db.scalars(
            select(TaskRecipient.student_id).where(TaskRecipient.task_id == task.id)
        )).all())

    if current_user.role == UserRole.STUDENT:
        if completion:
            t_resp.my_completion_id = completion.id
            t_resp.my_status = completion.status
            t_resp.points_earned = (
                completion.points_awarded
                if completion.status == CompletionStatus.COMPLETED
                else 0
            )
        if task.resource_type == TaskResourceType.PLAYLIST:
            progress_rows = await repo.list_student_playlist_video_progress(
                current_user.id, [task.id]
            )
            completions = [
                item
                for item in await repo.list_student_completions(current_user.id)
                if item.task_id == task.id and item.submission_video_id is not None
            ]
            playlist_states = {
                row.video_id: TaskPlaylistVideoState(
                    video_id=row.video_id,
                    progress_percent=row.progress_percent,
                )
                for row in progress_rows
            }
            for item in completions:
                state = playlist_states.setdefault(
                    item.submission_video_id,
                    TaskPlaylistVideoState(video_id=item.submission_video_id),
                )
                state.completion_id = item.id
                state.status = item.status
                state.points_earned = (
                    item.points_awarded
                    if item.status == CompletionStatus.COMPLETED
                    else 0
                )
            t_resp.my_playlist_progress = sorted(
                playlist_states.values(), key=lambda state: state.video_id
            )

    return t_resp


@router.post("", response_model=TaskResponse)
async def create_assignment_task(
    data: TaskCreate,
    current_user: User = Depends(require_role([UserRole.TEACHER, UserRole.ADMIN])),
    db: AsyncSession = Depends(get_db),
):
    service = TaskService(db)
    task = await service.create_assignment_task(data, current_user)
    t_resp = TaskResponse.model_validate(task)
    t_resp.course_title = task.course.title if task.course else "Course"
    return t_resp


@router.patch("/{task_id}", response_model=TaskResponse)
async def update_task(
    task_id: uuid.UUID,
    data: TaskUpdate,
    current_user: User = Depends(require_role([UserRole.TEACHER, UserRole.ADMIN])),
    db: AsyncSession = Depends(get_db),
):
    service = TaskService(db)
    task = await service.update_task(task_id, data, current_user)
    t_resp = TaskResponse.model_validate(task)
    t_resp.course_title = task.course.title if task.course else "Course"
    return t_resp


@router.post("/{task_id}/archive", response_model=TaskResponse)
async def archive_task(
    task_id: uuid.UUID,
    current_user: User = Depends(require_role([UserRole.TEACHER, UserRole.ADMIN])),
    db: AsyncSession = Depends(get_db),
):
    service = TaskService(db)
    task = await service.archive_task(task_id, current_user)
    t_resp = TaskResponse.model_validate(task)
    t_resp.course_title = task.course.title if task.course else "Course"
    return t_resp


@router.delete("/{task_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_task(
    task_id: uuid.UUID,
    current_user: User = Depends(require_role([UserRole.TEACHER, UserRole.ADMIN])),
    db: AsyncSession = Depends(get_db),
):
    await TaskService(db).delete_task(task_id, current_user)


@router.post("/{task_id}/complete")
async def submit_assignment_task(
    task_id: uuid.UUID,
    body: TaskCompleteRequest,
    current_user: User = Depends(require_role(UserRole.STUDENT)),
    db: AsyncSession = Depends(get_db),
):
    service = TaskService(db)
    completion = await service.submit_assignment(
        task_id, current_user.id, body.note, body.url, body.video_id
    )
    return {
        "completion_id": str(completion.id),
        "status": completion.status.value,
        "submitted_at": completion.submitted_at.isoformat(),
        "points_awarded": completion.points_awarded,
        "completed_at": completion.completed_at.isoformat() if completion.completed_at else None,
    }


@router.post("/{task_id}/video-progress", response_model=TaskVideoProgressResponse)
async def update_task_video_progress(
    task_id: uuid.UUID,
    body: TaskVideoProgressRequest,
    current_user: User = Depends(require_role(UserRole.STUDENT)),
    db: AsyncSession = Depends(get_db),
):
    service = TaskService(db)
    progress = await service.update_video_progress(
        task_id,
        current_user.id,
        body.progress_percent,
        body.video_duration_seconds,
        body.video_id,
    )
    return {"progress_percent": progress}


@router.post("/completions/{completion_id}/approve")
async def approve_task_completion(
    completion_id: uuid.UUID,
    body: TaskReviewRequest,
    current_user: User = Depends(require_role([UserRole.TEACHER, UserRole.ADMIN])),
    db: AsyncSession = Depends(get_db),
):
    service = TaskService(db)
    comp = await service.approve_assignment(completion_id, current_user, body.review_note)
    return {
        "status": comp.status.value,
        "points_awarded": comp.points_awarded,
        "completed_at": comp.completed_at.isoformat() if comp.completed_at else None,
    }


@router.post("/completions/{completion_id}/reject")
async def reject_task_completion(
    completion_id: uuid.UUID,
    body: TaskReviewRequest,
    current_user: User = Depends(require_role([UserRole.TEACHER, UserRole.ADMIN])),
    db: AsyncSession = Depends(get_db),
):
    service = TaskService(db)
    comp = await service.reject_assignment(completion_id, current_user, body.review_note)
    return {
        "status": comp.status.value,
        "points_awarded": 0,
    }
