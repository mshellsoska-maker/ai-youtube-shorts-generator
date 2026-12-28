import asyncio
import os
from logging.config import fileConfig

from sqlalchemy import Connection

from alembic import context
from app import models  # noqa: F401  (registers the tables)
from app.config import get_settings
from app.db import Base, UTCDateTime, create_engine

config = context.config
if config.config_file_name:
    fileConfig(config.config_file_name, disable_existing_loggers=False)


def render_item(type_: str, obj: object, autogen_context: object) -> str | bool:
    # Migrations must not depend on application code.
    return "sa.DateTime(timezone=True)" if type_ == "type" and isinstance(obj, UTCDateTime) else False


def run(connection: Connection) -> None:
    context.configure(
        connection=connection,
        target_metadata=Base.metadata,
        render_item=render_item,
        render_as_batch=connection.dialect.name == "sqlite",
    )
    with context.begin_transaction():
        context.run_migrations()


async def main() -> None:
    engine = create_engine(os.environ.get("DATABASE_URL") or get_settings().database_url)
    async with engine.connect() as connection:
        await connection.run_sync(run)
        await connection.commit()
    await engine.dispose()


asyncio.run(main())
