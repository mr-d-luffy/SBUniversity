"""Add teacher-awarded student reward points.

Revision ID: 023_teacher_reward_points
Revises: 022_youtube_playlist_tasks
Create Date: 2026-12-24
"""
import sqlalchemy as sa
from alembic import op

revision = "023_teacher_reward_points"
down_revision = "022_youtube_playlist_tasks"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "student_rewards",
        sa.Column("id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column(
            "student_id",
            sa.Uuid(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "course_id",
            sa.Uuid(as_uuid=True),
            sa.ForeignKey("courses.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "awarded_by",
            sa.Uuid(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("points", sa.Integer(), nullable=False),
        sa.Column("reason", sa.String(length=500), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.CheckConstraint(
            "points > 0 AND points <= 1000",
            name="ck_student_rewards_points_range",
        ),
    )
    op.create_index(
        "ix_student_rewards_student_id", "student_rewards", ["student_id"]
    )
    op.create_index(
        "ix_student_rewards_course_id", "student_rewards", ["course_id"]
    )
    op.create_index(
        "ix_student_rewards_student_course",
        "student_rewards",
        ["student_id", "course_id"],
    )


def downgrade() -> None:
    op.drop_index("ix_student_rewards_student_course", table_name="student_rewards")
    op.drop_index("ix_student_rewards_course_id", table_name="student_rewards")
    op.drop_index("ix_student_rewards_student_id", table_name="student_rewards")
    op.drop_table("student_rewards")
