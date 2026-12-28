from __future__ import annotations

import secrets
from dataclasses import dataclass
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import BalanceTransaction, BalanceTxKind, User

REF_PREFIX = "ref_"


async def get_or_create_user(
    session: AsyncSession, user_id: int, first_name: str, username: str | None, start_param: str | None = None
) -> User:
    """Upsert a Telegram user. A referrer is attached only at first contact and never changes later."""
    user = await session.get(User, user_id)
    if user is None:
        referrer_id = None
        if start_param and start_param.startswith(REF_PREFIX):
            code = start_param.removeprefix(REF_PREFIX)
            referrer_id = await session.scalar(select(User.id).where(User.ref_code == code))
        user = User(
            id=user_id,
            first_name=first_name[:128],
            username=username,
            ref_code=secrets.token_hex(5),
            referrer_id=referrer_id,
            balance=Decimal(0),
            is_banned=False,
        )
        session.add(user)
        try:
            await session.commit()
        except IntegrityError:
            # The Mini App fires several requests at once on the first launch: another one won.
            await session.rollback()
            user = await session.get_one(User, user_id)
    elif user.first_name != first_name[:128] or user.username != username:
        user.first_name, user.username = first_name[:128], username
        await session.commit()
    return user


@dataclass(frozen=True, slots=True)
class ReferralStats:
    invited: int
    earned: Decimal


async def referral_stats(session: AsyncSession, user_id: int) -> ReferralStats:
    invited = await session.scalar(select(func.count()).select_from(User).where(User.referrer_id == user_id))
    earned = await session.scalar(
        select(func.sum(BalanceTransaction.amount)).where(
            BalanceTransaction.user_id == user_id,
            BalanceTransaction.kind.in_([BalanceTxKind.REFERRAL, BalanceTxKind.REFERRAL_REVERSAL]),
        )
    )
    return ReferralStats(invited or 0, earned or Decimal(0))
