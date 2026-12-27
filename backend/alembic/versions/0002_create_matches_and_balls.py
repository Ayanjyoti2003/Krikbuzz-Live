"""Create matches and balls tables for live match engine.

Revision ID: 0002_create_matches_and_balls
Revises: 0001_create_users
Create Date: 2026-12-26
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0002_create_matches_and_balls"
down_revision: Union[str, None] = "0001_create_users"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "matches",
        sa.Column("id", sa.String(length=64), primary_key=True, nullable=False),
        sa.Column(
            "status",
            sa.Enum(
                "SCHEDULED",
                "LIVE",
                "INNINGS_BREAK",
                "COMPLETED",
                name="matchstatus",
                native_enum=False,
                length=32,
            ),
            nullable=False,
        ),
        sa.Column("team_a", sa.String(length=100), nullable=False),
        sa.Column("team_b", sa.String(length=100), nullable=False),
        sa.Column("total_overs", sa.Integer(), nullable=False, server_default="20"),
        sa.Column("batting_team", sa.String(length=100), nullable=False),
        sa.Column("bowling_team", sa.String(length=100), nullable=False),
        sa.Column("innings", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("runs", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("wickets", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("legal_balls", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("target", sa.Integer(), nullable=True),
        sa.Column("first_innings_runs", sa.Integer(), nullable=True),
        sa.Column("first_innings_wickets", sa.Integer(), nullable=True),
        sa.Column("first_innings_legal_balls", sa.Integer(), nullable=True),
        sa.Column("result", sa.String(length=255), nullable=True),
        sa.Column("last_seq", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("cycle_number", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("innings IN (1, 2)", name="ck_matches_innings_valid"),
        sa.CheckConstraint("wickets >= 0 AND wickets <= 10", name="ck_matches_wickets_range"),
        sa.CheckConstraint(
            "runs >= 0 AND legal_balls >= 0 AND last_seq >= 0 AND cycle_number >= 1",
            name="ck_matches_counters_non_negative",
        ),
        sa.CheckConstraint("total_overs > 0", name="ck_matches_total_overs_positive"),
    )
    op.create_index("ix_matches_status", "matches", ["status"])

    op.create_table(
        "balls",
        sa.Column("id", sa.Uuid(as_uuid=True), primary_key=True, nullable=False),
        sa.Column(
            "match_id",
            sa.String(length=64),
            sa.ForeignKey("matches.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("seq", sa.Integer(), nullable=False),
        sa.Column("cycle_number", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("innings", sa.Integer(), nullable=False),
        sa.Column("over_number", sa.Integer(), nullable=False),
        sa.Column("delivery_number", sa.Integer(), nullable=False),
        sa.Column("batter", sa.String(length=100), nullable=False),
        sa.Column("bowler", sa.String(length=100), nullable=False),
        sa.Column("batter_runs", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("extras", sa.Integer(), nullable=False, server_default="0"),
        sa.Column(
            "extra_type",
            sa.Enum(
                "WIDE",
                "NO_BALL",
                "BYE",
                "LEG_BYE",
                name="extratype",
                native_enum=False,
                length=16,
            ),
            nullable=True,
        ),
        sa.Column("total_runs", sa.Integer(), nullable=False),
        sa.Column("is_wicket", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("dismissal_type", sa.String(length=50), nullable=True),
        sa.Column("is_legal_delivery", sa.Boolean(), nullable=False),
        sa.Column("commentary", sa.String(length=500), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("match_id", "seq", name="uq_balls_match_seq"),
        sa.CheckConstraint("seq > 0", name="ck_balls_seq_positive"),
        sa.CheckConstraint("innings IN (1, 2)", name="ck_balls_innings_valid"),
        sa.CheckConstraint("over_number >= 0", name="ck_balls_over_non_negative"),
        sa.CheckConstraint(
            "delivery_number >= 1 AND delivery_number <= 6",
            name="ck_balls_delivery_number_range",
        ),
        sa.CheckConstraint(
            "batter_runs >= 0 AND extras >= 0 AND total_runs = batter_runs + extras",
            name="ck_balls_runs_consistent",
        ),
        sa.CheckConstraint("cycle_number >= 1", name="ck_balls_cycle_positive"),
    )
    op.create_index("ix_balls_match_id", "balls", ["match_id"])
    op.create_index("ix_balls_match_innings_seq", "balls", ["match_id", "innings", "seq"])


def downgrade() -> None:
    op.drop_index("ix_balls_match_innings_seq", table_name="balls")
    op.drop_index("ix_balls_match_id", table_name="balls")
    op.drop_table("balls")
    op.drop_index("ix_matches_status", table_name="matches")
    op.drop_table("matches")
