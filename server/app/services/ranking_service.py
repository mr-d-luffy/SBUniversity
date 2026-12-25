import asyncio
import json
import uuid
from datetime import datetime, timezone
from typing import List, Optional

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.logging import logger
from app.core.redis import get_redis_client
from app.db.models.activity import UserActivityDay
from app.db.models.user import UserStatus
from app.repositories.task_repository import TaskRepository
from app.repositories.user_repository import UserRepository
from app.schemas.ranking import LeaderboardResponse, MyRankResponse, RankedStudentItem

REDIS_KEY_LB_OVERALL = "lb:overall"
REDIS_CHANNEL_LB_UPDATES = "lb:updates"


def get_overall_leaderboard_key() -> str:
    month = TaskRepository.current_month_start().strftime("%Y-%m")
    return f"{REDIS_KEY_LB_OVERALL}:{month}"


def compute_leaderboard_score(points: int, last_completed_at: Optional[datetime]) -> float:
    """
    Score formula: points + (1 - epoch_seconds / 1e10)
    Points are positive integers. The fraction breaks ties:
    Earlier completion timestamp yields a higher fraction.
    """
    if points <= 0:
        return 0.0
    epoch = last_completed_at.timestamp() if last_completed_at else 0.0
    tie_break_fraction = max(0.0, min(0.999999, 1.0 - (epoch / 1e10)))
    return float(points) + tie_break_fraction


class RankingService:
    def __init__(self, db: AsyncSession):
        self.db = db
        self.task_repo = TaskRepository(db)
        self.user_repo = UserRepository(db)

    async def _get_portal_time(
        self, student_ids: List[uuid.UUID], month_start: datetime
    ) -> dict[uuid.UUID, int]:
        if not student_ids:
            return {}

        rows = (
            await self.db.execute(
                select(
                    UserActivityDay.user_id,
                    func.sum(UserActivityDay.active_seconds),
                )
                .where(
                    UserActivityDay.user_id.in_(student_ids),
                    UserActivityDay.activity_date >= month_start.date(),
                    UserActivityDay.activity_date <= datetime.now(timezone.utc).date(),
                )
                .group_by(UserActivityDay.user_id)
            )
        ).all()
        return {student_id: int(seconds) for student_id, seconds in rows}

    async def refresh_student(self, student_id: uuid.UUID) -> None:
        """
        Recomputes student points from DB and sets score absolutely in Redis.
        Broadcasts live update event over Redis pub/sub.
        """
        user = await self.user_repo.get_by_id(student_id)
        redis = await get_redis_client()

        # If user is not active, remove from leaderboard
        if not user or user.status != UserStatus.ACTIVE:
            await redis.zrem(get_overall_leaderboard_key(), str(student_id))
            await redis.publish(REDIS_CHANNEL_LB_UPDATES, json.dumps({"action": "remove", "student_id": str(student_id)}))
            return

        total_points, tasks_completed, last_completed_at = (
            await self.task_repo.get_student_points_summary(
                student_id, since=self.task_repo.current_month_start()
            )
        )
        leaderboard_key = get_overall_leaderboard_key()

        if total_points <= 0:
            await redis.zrem(leaderboard_key, str(student_id))
        else:
            score = compute_leaderboard_score(total_points, last_completed_at)
            await redis.zadd(leaderboard_key, {str(student_id): score})

        # Broadcast update for live SSE listeners
        payload = {
            "action": "update",
            "student_id": str(student_id),
            "points": total_points,
            "tasks_completed": tasks_completed,
            "timestamp": datetime.now(timezone.utc).isoformat(),
        }
        await redis.publish(REDIS_CHANNEL_LB_UPDATES, json.dumps(payload))
        logger.info("Refreshed ranking for student %s: points=%d", student_id, total_points)

    async def get_top_students(
        self,
        scope: str = "overall",
        course_id: Optional[uuid.UUID] = None,
        limit: int = 4,
    ) -> LeaderboardResponse:
        month_start = self.task_repo.current_month_start()
        if scope == "course" and course_id:
            db_top = await self.task_repo.get_top_students_sql(
                course_id=course_id,
                limit=limit,
                since=month_start,
            )
            items = [
                RankedStudentItem(
                    rank=rank,
                    student_id=student_id,
                    name=name,
                    avatar_url=avatar,
                    points=int(points),
                    tasks_completed=int(tasks_completed),
                )
                for rank, (
                    student_id,
                    name,
                    avatar,
                    points,
                    tasks_completed,
                    _,
                ) in enumerate(db_top, start=1)
            ]
            portal_time = await self._get_portal_time(
                [item.student_id for item in items], month_start
            )
            items = [
                item.model_copy(
                    update={"portal_time_seconds": portal_time.get(item.student_id, 0)}
                )
                for item in items
            ]
            return LeaderboardResponse(
                updated_at=datetime.now(timezone.utc),
                scope=scope,
                course_id=course_id,
                items=items,
            )

        redis = await get_redis_client()
        key = get_overall_leaderboard_key()

        # Fetch top members from Redis
        try:
            top_member_ids = await redis.zrevrange(key, 0, limit - 1)
        except Exception as e:
            logger.warning("Redis leaderboard fetch failed: %s; falling back to DB", e)
            top_member_ids = []

        items: List[RankedStudentItem] = []

        if top_member_ids:
            member_ids = []
            for m_id in top_member_ids:
                try:
                    member_ids.append(uuid.UUID(str(m_id)))
                except ValueError:
                    logger.warning(
                        "Skipping invalid student ID in leaderboard: %s", m_id
                    )

            summaries = await self.task_repo.get_student_points_summaries(
                member_ids, since=month_start
            )
            for rank_idx, m_id in enumerate(top_member_ids, start=1):
                try:
                    student_id = uuid.UUID(str(m_id))
                except ValueError:
                    continue
                summary = summaries.get(student_id)
                if summary:
                    name, avatar, points, tasks_completed = summary
                    if points > 0:
                        items.append(
                            RankedStudentItem(
                                rank=rank_idx,
                                student_id=student_id,
                                name=name,
                                avatar_url=avatar,
                                points=points,
                                tasks_completed=tasks_completed,
                            )
                        )

        # If Redis was empty or cold, fall back to SQL and seed Redis
        if not items:
            db_top = await self.task_repo.get_top_students_sql(
                course_id=course_id, limit=limit, since=month_start
            )
            redis_scores = {}
            for rank_idx, (s_id, name, avatar, pts, cnt, last_comp) in enumerate(db_top, start=1):
                items.append(
                    RankedStudentItem(
                        rank=rank_idx,
                        student_id=s_id,
                        name=name,
                        avatar_url=avatar,
                        points=int(pts),
                        tasks_completed=int(cnt),
                    )
                )
                redis_scores[str(s_id)] = compute_leaderboard_score(int(pts), last_comp)
            if redis_scores:
                try:
                    await redis.zadd(key, redis_scores)
                except Exception as e:
                    logger.warning("Redis leaderboard seed failed: %s", e)

        portal_time = await self._get_portal_time(
            [item.student_id for item in items], month_start
        )
        items = [
            item.model_copy(
                update={"portal_time_seconds": portal_time.get(item.student_id, 0)}
            )
            for item in items
        ]
        return LeaderboardResponse(
            updated_at=datetime.now(timezone.utc),
            scope=scope,
            course_id=course_id,
            items=items,
        )

    async def get_student_rank(
        self,
        student_id: uuid.UUID,
        scope: str = "overall",
        course_id: Optional[uuid.UUID] = None,
    ) -> MyRankResponse:
        if scope == "course" and course_id:
            ranking = await self.task_repo.get_student_ranking_summary(
                student_id,
                course_id,
                since=self.task_repo.current_month_start(),
            )
            if ranking is None:
                return MyRankResponse(
                    student_id=student_id,
                    rank=None,
                    points=0,
                    tasks_completed=0,
                )
            rank, points, tasks_completed = ranking
            return MyRankResponse(
                student_id=student_id,
                rank=rank,
                points=points,
                tasks_completed=tasks_completed,
            )

        redis = await get_redis_client()
        key = get_overall_leaderboard_key() if scope == "overall" or not course_id else f"lb:course:{course_id}"

        total_pts, tasks_cnt, _ = await self.task_repo.get_student_points_summary(
            student_id, since=self.task_repo.current_month_start()
        )
        if total_pts <= 0:
            return MyRankResponse(student_id=student_id, rank=None, points=0, tasks_completed=0)

        rank_val = None
        try:
            zrank = await redis.zrevrank(key, str(student_id))
            if zrank is not None:
                rank_val = zrank + 1
        except Exception as exc:
            logger.warning("Redis student-rank lookup failed: %s", exc)

        return MyRankResponse(
            student_id=student_id,
            rank=rank_val,
            points=total_pts,
            tasks_completed=tasks_cnt,
        )

    async def get_student_ranks(
        self, student_ids: List[uuid.UUID]
    ) -> dict[uuid.UUID, Optional[int]]:
        if not student_ids:
            return {}

        redis = await get_redis_client()
        key = get_overall_leaderboard_key()
        try:
            pipeline_factory = getattr(redis, "pipeline", None)
            if pipeline_factory is None:
                ranks = await asyncio.gather(
                    *(
                        redis.zrevrank(key, str(student_id))
                        for student_id in student_ids
                    )
                )
            else:
                pipeline = pipeline_factory(transaction=False)
                for student_id in student_ids:
                    pipeline.zrevrank(key, str(student_id))
                ranks = await pipeline.execute()
        except Exception as exc:
            logger.warning("Redis student-rank batch lookup failed: %s", exc)
            ranks = [None] * len(student_ids)

        return {
            student_id: rank + 1 if rank is not None else None
            for student_id, rank in zip(student_ids, ranks)
        }

    async def rebuild_all_scores(self) -> int:
        """Rebuild the current calendar month's overall leaderboard."""
        key = get_overall_leaderboard_key()
        db_top = await self.task_repo.get_top_students_sql(
            limit=5000, since=self.task_repo.current_month_start()
        )
        redis = await get_redis_client()
        await redis.delete(key)
        redis_scores = {}
        for s_id, _, _, pts, _, last_comp in db_top:
            redis_scores[str(s_id)] = compute_leaderboard_score(int(pts), last_comp)
        if redis_scores:
            await redis.zadd(key, redis_scores)
        count = len(redis_scores)
        logger.info("Rebuilt Redis leaderboard for %d students", count)
        return count
