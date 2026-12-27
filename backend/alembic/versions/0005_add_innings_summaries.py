"""Add innings_summaries table for persisted AI innings summaries (G2).

Revision ID: 0005_add_innings_summaries
Revises: 0004_add_strike_tracking_fields
Create Date: 2026-12-27
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0005_add_innings_summaries"
down_revision: Union[str, None] = "0004_add_strike_tracking_fields"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "innings_summaries",
        sa.Column("id", sa.Uuid(as_uuid=True), primary_key=True, nullable=False),
        sa.Column(
            "match_id",
            sa.String(length=64),
            sa.ForeignKey("matches.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("cycle_number", sa.Integer(), nullable=False),
        sa.Column("innings", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False, server_default="pending"),
        sa.Column("overview", sa.String(length=600), nullable=True),
        sa.Column("highlights_json", sa.Text(), nullable=True),
        sa.Column("provider", sa.String(length=32), nullable=True),
        sa.Column("model", sa.String(length=100), nullable=True),
        sa.Column("error_category", sa.String(length=64), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint(
            "match_id",
            "cycle_number",
            "innings",
            name="uq_innings_summaries_unique",
        ),
        sa.CheckConstraint("cycle_number >= 1", name="ck_innings_summaries_cycle_positive"),
        sa.CheckConstraint("innings IN (1, 2)", name="ck_innings_summaries_innings_valid"),
        sa.CheckConstraint(
            "status IN ('pending', 'ready', 'unavailable')",
            name="ck_innings_summaries_status_valid",
        ),
    )
    op.create_index(
        "ix_innings_summaries_match_cycle_innings",
        "innings_summaries",
        ["match_id", "cycle_number", "innings"],
    )


def downgrade() -> None:
    op.drop_index("ix_innings_summaries_match_cycle_innings", table_name="innings_summaries")
    op.drop_table("innings_summaries")
