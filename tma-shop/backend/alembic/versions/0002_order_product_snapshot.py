"""Remember the category and product of an order.

Revision ID: 0002
Revises: 0001
Create Date: 2026-12-29
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0002"
down_revision: str | None = "0001"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # The server default only fills existing rows; the application always sends a value.
    op.add_column("orders", sa.Column("category", sa.String(64), nullable=False, server_default=""))
    op.add_column("orders", sa.Column("product_slug", sa.String(96), nullable=False, server_default=""))
    op.execute(
        """
        UPDATE orders SET
            product_slug = (
                SELECT p.slug FROM product_variants v JOIN products p ON p.id = v.product_id
                WHERE v.id = orders.variant_id
            ),
            category = (
                SELECT c.slug FROM product_variants v JOIN products p ON p.id = v.product_id
                JOIN categories c ON c.id = p.category_id
                WHERE v.id = orders.variant_id
            )
        """
    )


def downgrade() -> None:
    op.drop_column("orders", "product_slug")
    op.drop_column("orders", "category")
