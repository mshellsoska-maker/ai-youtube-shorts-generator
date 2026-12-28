"""Small key-value facade: Redis in production, in-process memory when REDIS_URL is not set."""

from __future__ import annotations

import time
import uuid
from abc import ABC, abstractmethod
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from redis.asyncio import Redis


class LockBusyError(Exception):
    """Somebody else is processing the same key right now."""


class KeyValueStore(ABC):
    @abstractmethod
    async def get(self, key: str) -> str | None: ...

    @abstractmethod
    async def set(self, key: str, value: str, ttl: int) -> None: ...

    @abstractmethod
    async def acquire(self, key: str, token: str, ttl: int) -> bool: ...

    @abstractmethod
    async def release(self, key: str, token: str) -> None: ...

    @abstractmethod
    async def hit(self, key: str, window: int) -> int:
        """Increment a fixed-window counter and return its value."""

    async def close(self) -> None:
        return None

    @asynccontextmanager
    async def lock(self, key: str, ttl: int = 30) -> AsyncIterator[None]:
        """Non-blocking lock against concurrent duplicates.

        It is only the first line of defence. The guarantee itself comes from conditional UPDATEs
        and unique constraints in the database, so an expired lock cannot cause a double delivery.
        """
        token = uuid.uuid4().hex
        if not await self.acquire(f"lock:{key}", token, ttl):
            raise LockBusyError(key)
        try:
            yield
        finally:
            await self.release(f"lock:{key}", token)


class RedisStore(KeyValueStore):
    _RELEASE = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end return 0"

    def __init__(self, redis: Redis) -> None:
        self.redis = redis

    async def get(self, key: str) -> str | None:
        value = await self.redis.get(key)
        return value.decode() if isinstance(value, bytes) else value

    async def set(self, key: str, value: str, ttl: int) -> None:
        await self.redis.set(key, value, ex=ttl)

    async def acquire(self, key: str, token: str, ttl: int) -> bool:
        return bool(await self.redis.set(key, token, nx=True, ex=ttl))

    async def release(self, key: str, token: str) -> None:
        await self.redis.eval(self._RELEASE, 1, key, token)

    async def hit(self, key: str, window: int) -> int:
        async with self.redis.pipeline(transaction=True) as pipe:
            pipe.incr(key)
            pipe.expire(key, window, nx=True)
            result = await pipe.execute()
        return int(result[0])

    async def close(self) -> None:
        await self.redis.aclose()


class MemoryStore(KeyValueStore):
    def __init__(self) -> None:
        self._data: dict[str, tuple[str, float]] = {}

    def _peek(self, key: str) -> str | None:
        item = self._data.get(key)
        if item is None:
            return None
        if item[1] <= time.monotonic():
            del self._data[key]
            return None
        return item[0]

    async def get(self, key: str) -> str | None:
        return self._peek(key)

    async def set(self, key: str, value: str, ttl: int) -> None:
        self._data[key] = (value, time.monotonic() + ttl)

    async def acquire(self, key: str, token: str, ttl: int) -> bool:
        if self._peek(key) is not None:
            return False
        self._data[key] = (token, time.monotonic() + ttl)
        return True

    async def release(self, key: str, token: str) -> None:
        if self._peek(key) == token:
            del self._data[key]

    async def hit(self, key: str, window: int) -> int:
        current = self._peek(key)
        if current is None:
            self._data[key] = ("1", time.monotonic() + window)
            return 1
        count = int(current) + 1
        self._data[key] = (str(count), self._data[key][1])
        return count
