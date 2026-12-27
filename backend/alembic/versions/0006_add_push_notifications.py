"""Add push_tokens and push_notification_events tables for Expo Push delivery.

Revision ID: 0006_add_push_notifications
Revises: 0005_add_innings_summaries
Create Date: 2026-12-28
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0006_add_push_notifications"
down_revision: Union[str, None] = "0005_add_innings_summaries"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "push_tokens",
        sa.Column("id", sa.Uuid(as_uuid=True), primary_key=True, nullable=False),
        sa.Column(
            "user_id",
            sa.Uuid(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("token", sa.String(length=255), nullable=False),
        sa.Column("platform", sa.String(length=16), nullable=False, server_default="android"),
        sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("is_valid", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("last_error_code", sa.String(length=64), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("token", name="uq_push_tokens_token"),
        sa.CheckConstraint("platform IN ('android', 'ios')", name="ck_push_tokens_platform_valid"),
    )
    op.create_index("ix_push_tokens_user_id", "push_tokens", ["user_id"])
    op.create_index("ix_push_tokens_enabled_valid", "push_tokens", ["enabled", "is_valid"])

    op.create_table(
        "push_notification_events",
        sa.Column("id", sa.Uuid(as_uuid=True), primary_key=True, nullable=False),
        sa.Column(
            "match_id",
            sa.String(length=64),
            sa.ForeignKey("matches.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("cycle_number", sa.Integer(), nullable=False),
        sa.Column("event_key", sa.String(length=128), nullable=False),
        sa.Column("event_type", sa.String(length=32), nullable=False),
        sa.Column("recipients_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint(
            "match_id",
            "cycle_number",
            "event_key",
            name="uq_push_notification_events_unique",
        ),
        sa.CheckConstraint("cycle_number >= 1", name="ck_push_events_cycle_positive"),
        sa.CheckConstraint(
            "event_type IN ('wicket', 'innings_break', 'match_completed')",
            name="ck_push_events_type_valid",
        ),
        sa.CheckConstraint(
            "recipients_count >= 0",
            name="ck_push_events_recipients_non_negative",
        ),
    )
    op.create_index(
        "ix_push_notification_events_match_cycle",
        "push_notification_events",
        ["match_id", "cycle_number"],
    )


def downgrade() -> None:
    op.drop_index(
        "ix_push_notification_events_match_cycle",
        table_name="push_notification_events",
    )
    op.drop_table("push_notification_events")
    op.drop_index("ix_push_tokens_enabled_valid", table_name="push_tokens")
    op.drop_index("ix_push_tokens_user_id", table_name="push_tokens")
    op.drop_table("push_tokens")
