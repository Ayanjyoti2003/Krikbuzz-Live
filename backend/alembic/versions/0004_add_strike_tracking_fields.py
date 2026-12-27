"""Add nullable strike-tracking columns to matches and balls.

Revision ID: 0004_add_strike_tracking_fields
Revises: 0003_add_ai_predictions_chat
Create Date: 2026-12-27

All added columns are nullable so existing historical records remain untouched
and legacy rows are never backfilled with fabricated player identities.
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0004_add_strike_tracking_fields"
down_revision: Union[str, None] = "0003_add_ai_predictions_chat"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("matches", sa.Column("striker", sa.String(length=100), nullable=True))
    op.add_column("matches", sa.Column("non_striker", sa.String(length=100), nullable=True))
    op.add_column("balls", sa.Column("non_striker", sa.String(length=100), nullable=True))
    op.add_column("balls", sa.Column("dismissed_batter", sa.String(length=100), nullable=True))


def downgrade() -> None:
    op.drop_column("balls", "dismissed_batter")
    op.drop_column("balls", "non_striker")
    op.drop_column("matches", "non_striker")
    op.drop_column("matches", "striker")
