"""Remember the bot's message with the payment buttons of an order.

Revision ID: 0003
Revises: 0002
Create Date: 2026-12-31
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0003"
down_revision: str | None = "0002"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("orders", sa.Column("checkout_message_id", sa.BigInteger(), nullable=True))


def downgrade() -> None:
    op.drop_column("orders", "checkout_message_id")
