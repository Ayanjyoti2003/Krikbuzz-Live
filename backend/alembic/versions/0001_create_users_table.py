"""Create users table (Phase 1 baseline).

Revision ID: 0001_create_users
Revises:
Create Date: 2026-12-26
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "0001_create_users"
down_revision: Union[str, None] = None
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    user_role = postgresql.ENUM("FAN", "ADMIN", name="userrole", create_type=False)
    user_role_create = sa.Enum("FAN", "ADMIN", name="userrole")
    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        user_role_create.create(bind, checkfirst=True)
        enum_col_type = user_role
    else:
        enum_col_type = sa.Enum("FAN", "ADMIN", name="userrole", native_enum=False)

    op.create_table(
        "users",
        sa.Column("id", sa.Uuid(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("name", sa.String(length=100), nullable=False),
        sa.Column("email", sa.String(length=255), nullable=False),
        sa.Column("password_hash", sa.String(length=255), nullable=False),
        sa.Column("role", enum_col_type, nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_users_email", "users", ["email"], unique=True)


def downgrade() -> None:
    op.drop_index("ix_users_email", table_name="users")
    op.drop_table("users")
    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        sa.Enum("FAN", "ADMIN", name="userrole").drop(bind, checkfirst=True)
