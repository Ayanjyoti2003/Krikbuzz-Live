"""Add ball_commentaries, predictions, scored_overs, and chat_messages tables.

Revision ID: 0003_add_ai_predictions_chat
Revises: 0002_create_matches_and_balls
Create Date: 2026-12-26
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0003_add_ai_predictions_chat"
down_revision: Union[str, None] = "0002_create_matches_and_balls"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "ball_commentaries",
        sa.Column("id", sa.Uuid(as_uuid=True), primary_key=True, nullable=False),
        sa.Column(
            "ball_id",
            sa.Uuid(as_uuid=True),
            sa.ForeignKey("balls.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "match_id",
            sa.String(length=64),
            sa.ForeignKey("matches.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("seq", sa.Integer(), nullable=False),
        sa.Column("commentary", sa.String(length=1000), nullable=False),
        sa.Column("source", sa.String(length=32), nullable=False),
        sa.Column("model", sa.String(length=100), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("ball_id", name="uq_ball_commentaries_ball_id"),
        sa.CheckConstraint("source IN ('groq', 'fallback')", name="ck_ball_commentaries_source"),
        sa.CheckConstraint("seq > 0", name="ck_ball_commentaries_seq_positive"),
    )
    op.create_index("ix_ball_commentaries_match_seq", "ball_commentaries", ["match_id", "seq"])

    op.create_table(
        "predictions",
        sa.Column("id", sa.Uuid(as_uuid=True), primary_key=True, nullable=False),
        sa.Column(
            "match_id",
            sa.String(length=64),
            sa.ForeignKey("matches.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "user_id",
            sa.Uuid(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("cycle_number", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("innings", sa.Integer(), nullable=False),
        sa.Column("over_number", sa.Integer(), nullable=False),
        sa.Column("bucket", sa.String(length=16), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False, server_default="pending"),
        sa.Column("actual_runs", sa.Integer(), nullable=True),
        sa.Column("actual_bucket", sa.String(length=16), nullable=True),
        sa.Column("points_awarded", sa.Integer(), nullable=True),
        sa.Column("locked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("scored_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint(
            "match_id",
            "cycle_number",
            "user_id",
            "innings",
            "over_number",
            name="uq_predictions_user_over",
        ),
        sa.CheckConstraint("cycle_number >= 1", name="ck_predictions_cycle_positive"),
        sa.CheckConstraint("innings IN (1, 2)", name="ck_predictions_innings_valid"),
        sa.CheckConstraint("over_number >= 0", name="ck_predictions_over_non_negative"),
        sa.CheckConstraint("bucket IN ('0-5', '6-10', '11+')", name="ck_predictions_bucket_valid"),
        sa.CheckConstraint(
            "status IN ('pending', 'locked', 'scored')",
            name="ck_predictions_status_valid",
        ),
        sa.CheckConstraint(
            "points_awarded IS NULL OR points_awarded IN (0, 3, 10)",
            name="ck_predictions_points_valid",
        ),
        sa.CheckConstraint(
            "actual_runs IS NULL OR actual_runs >= 0",
            name="ck_predictions_actual_runs_non_negative",
        ),
    )
    op.create_index(
        "ix_predictions_match_cycle_innings_over",
        "predictions",
        ["match_id", "cycle_number", "innings", "over_number"],
    )
    op.create_index("ix_predictions_match_user", "predictions", ["match_id", "user_id"])

    op.create_table(
        "scored_overs",
        sa.Column("id", sa.Uuid(as_uuid=True), primary_key=True, nullable=False),
        sa.Column(
            "match_id",
            sa.String(length=64),
            sa.ForeignKey("matches.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("cycle_number", sa.Integer(), nullable=False),
        sa.Column("innings", sa.Integer(), nullable=False),
        sa.Column("over_number", sa.Integer(), nullable=False),
        sa.Column("total_runs", sa.Integer(), nullable=False),
        sa.Column("actual_bucket", sa.String(length=16), nullable=False),
        sa.Column("legal_balls_in_over", sa.Integer(), nullable=False),
        sa.Column("scored_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint(
            "match_id",
            "cycle_number",
            "innings",
            "over_number",
            name="uq_scored_overs_unique",
        ),
        sa.CheckConstraint("cycle_number >= 1", name="ck_scored_overs_cycle_positive"),
        sa.CheckConstraint("innings IN (1, 2)", name="ck_scored_overs_innings_valid"),
        sa.CheckConstraint("over_number >= 0", name="ck_scored_overs_over_non_negative"),
        sa.CheckConstraint("total_runs >= 0", name="ck_scored_overs_runs_non_negative"),
        sa.CheckConstraint(
            "actual_bucket IN ('0-5', '6-10', '11+')",
            name="ck_scored_overs_bucket_valid",
        ),
    )

    op.create_table(
        "chat_messages",
        sa.Column("id", sa.Uuid(as_uuid=True), primary_key=True, nullable=False),
        sa.Column(
            "match_id",
            sa.String(length=64),
            sa.ForeignKey("matches.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "user_id",
            sa.Uuid(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("content", sa.String(length=500), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index(
        "ix_chat_messages_match_created",
        "chat_messages",
        ["match_id", "created_at"],
    )
    op.create_index(
        "ix_chat_messages_user_created",
        "chat_messages",
        ["user_id", "created_at"],
    )


def downgrade() -> None:
    op.drop_index("ix_chat_messages_user_created", table_name="chat_messages")
    op.drop_index("ix_chat_messages_match_created", table_name="chat_messages")
    op.drop_table("chat_messages")
    op.drop_table("scored_overs")
    op.drop_index("ix_predictions_match_user", table_name="predictions")
    op.drop_index("ix_predictions_match_cycle_innings_over", table_name="predictions")
    op.drop_table("predictions")
    op.drop_index("ix_ball_commentaries_match_seq", table_name="ball_commentaries")
    op.drop_table("ball_commentaries")
