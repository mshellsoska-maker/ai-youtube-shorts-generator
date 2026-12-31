"""Order lifecycle.

    pending_payment ──► paid ──► processing ──► completed
          │              └───────────┴──────────────┴──► refunded
          └──► cancelled ──► paid   (the money arrived after the invoice had expired)

Every transition is a conditional UPDATE (`WHERE status IN (...)`). Whoever changes the row owns the side
effects; a duplicate webhook or a second worker matches zero rows and stops.
"""

from __future__ import annotations

import logging
import re
from collections.abc import Callable, Coroutine
from datetime import timedelta
from decimal import ROUND_DOWN, Decimal
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import joinedload

from app.config import Settings
from app.db import SessionFactory, utcnow
from app.errors import ConflictError, DomainError, NotFoundError
from app.fulfillment.base import (
    Delivery,
    ProviderError,
    ProviderOrderRequest,
    ProviderResult,
    ProviderState,
)  # fmt: skip
from app.fulfillment.registry import ProviderRegistry
from app.kv import KeyValueStore, LockBusyError
from app.models import (
    BalanceTransaction,
    BalanceTxKind,
    Category,
    FulfillmentType,
    Order,
    OrderStatus,
    Payment,
    PaymentStatus,
    Product,
    ProductVariant,
    User,
)  # fmt: skip
from app.payments.base import PaymentConfirmation, RefundTarget
from app.payments.registry import GatewayRegistry
from app.services.catalog import CatalogService
from app.services.notifier import Notifier

logger = logging.getLogger(__name__)

POLL_INTERVAL = timedelta(seconds=5)
STUCK_AFTER = timedelta(minutes=5)
OPEN = (OrderStatus.PAID, OrderStatus.PROCESSING)

Spawn = Callable[[Coroutine[Any, Any, None]], None]


class OrderService:
    def __init__(
        self,
        settings: Settings,
        sessions: SessionFactory,
        kv: KeyValueStore,
        gateways: GatewayRegistry,
        providers: ProviderRegistry,
        catalog: CatalogService,
        notifier: Notifier,
        spawn: Spawn,
    ) -> None:
        self._settings = settings
        self._sessions = sessions
        self._kv = kv
        self._gateways = gateways
        self._providers = providers
        self._catalog = catalog
        self._notifier = notifier
        self._spawn = spawn

    # ------------------------------------------------------------------ customer actions

    def can_sell(self, provider: str, user_id: int) -> bool:
        """Fake codes of MockProvider must never reach a paying customer."""
        return provider != "mock" or self._settings.allow_mock_sales or user_id in self._settings.admin_ids

    async def create(
        self, user_id: int, variant_id: int, input_data: dict[str, str], checkout_message_id: int | None = None
    ) -> Order:
        if await self._kv.hit(f"rate:orders:{user_id}", 60) > 10:
            raise DomainError("Слишком много заказов подряд, подождите минуту", "too_many_orders", 429)
        async with self._sessions() as session:
            variant = await session.scalar(
                select(ProductVariant)
                .join(ProductVariant.product)
                .join(Product.category)
                .where(
                    ProductVariant.id == variant_id,
                    ProductVariant.is_active.is_(True),
                    ProductVariant.is_available.is_(True),
                    Product.is_active.is_(True),
                    Category.is_active.is_(True),
                )
                .options(joinedload(ProductVariant.product).joinedload(Product.category))
            )
            if variant is None:
                raise NotFoundError("Товар больше не продаётся")
            if not self.can_sell(variant.provider, user_id):
                raise ConflictError("Этот товар скоро появится в продаже", "coming_soon")
            if await self._catalog.out_of_stock(session, [variant]):
                raise ConflictError("Товар закончился", "out_of_stock")
            product = variant.product
            order = Order(
                user_id=user_id,
                variant_id=variant.id,
                status=OrderStatus.PENDING_PAYMENT,
                product_title=product.title,
                variant_title=variant.title,
                icon=product.icon,
                color=product.color,
                category=product.category.slug,
                product_slug=product.slug,
                provider=variant.provider,
                sku=variant.sku,
                fulfillment_type=variant.fulfillment_type,
                cost=variant.cost,
                amount=await self._catalog.price(session, variant, product),
                currency=self._settings.base_currency,
                input_data=validate_input(variant.input_fields, input_data),
                expires_at=utcnow() + timedelta(minutes=self._settings.order_ttl_minutes),
                checkout_message_id=checkout_message_id,
            )
            session.add(order)
            await session.commit()
            return order

    async def get_for_user(self, session: AsyncSession, user_id: int, order_id: int) -> Order:
        order = await session.get(Order, order_id)
        if order is None or order.user_id != user_id:
            raise NotFoundError("Заказ не найден")
        return order

    async def pay(self, user_id: int, order_id: int, method: str, asset: str | None) -> Payment:
        gateway = self._gateways.get_available(method, admin=user_id in self._settings.admin_ids)
        if gateway.assets:
            asset = asset or gateway.assets[0]
            if asset not in gateway.assets:
                raise DomainError("Эта валюта не поддерживается", "bad_asset")
        else:
            asset = self._settings.base_currency
        try:
            async with self._kv.lock(f"pay:{order_id}"), self._sessions() as session:
                order = await self.get_for_user(session, user_id, order_id)
                if order.status is not OrderStatus.PENDING_PAYMENT or order.expires_at <= utcnow():
                    raise ConflictError("Заказ уже оплачен или истёк", "order_not_payable")
                existing = await session.scalar(
                    select(Payment).where(
                        Payment.order_id == order.id,
                        Payment.gateway == method,
                        Payment.asset == asset,
                        Payment.status == PaymentStatus.PENDING,
                    )
                )
                if existing is not None:
                    return existing  # reopen the same invoice instead of issuing a second one

                payment = Payment(
                    order_id=order.id,
                    user_id=user_id,
                    gateway=method,
                    asset=asset,
                    amount=order.amount,
                    status=PaymentStatus.PENDING,
                )
                session.add(payment)
                await session.flush()
                start = await gateway.create_payment(session, order, payment)
                payment.pay_url = start.pay_url
                payment.external_id = start.external_id
                payment.asset_amount = start.asset_amount
                await session.flush()
                if start.paid:
                    await self._apply_payment(session, payment, None)
                await session.commit()
        except LockBusyError as exc:
            raise ConflictError("Платёж уже создаётся, подождите секунду", "busy") from exc
        if start.paid:
            self._spawn(self.fulfill(order_id))
        return payment

    async def attach_checkout(self, order_id: int, message_id: int) -> None:
        """Remember which message of the bot shows the payment buttons of this order."""
        async with self._sessions.begin() as session:
            await self._transition(session, order_id, (OrderStatus.PENDING_PAYMENT,), checkout_message_id=message_id)

    async def check(self, user_id: int, order_id: int) -> Order:
        """«Я оплатил»: ask the payment system right now instead of waiting for its webhook."""
        async with self._sessions() as session:
            order = await self.get_for_user(session, user_id, order_id)
            if order.status in (OrderStatus.PENDING_PAYMENT, OrderStatus.CANCELLED):
                if await self._kv.hit(f"rate:check:{order_id}", 10) <= 5:
                    await self.poll_order_payments(order_id)
                await session.refresh(order)
        return order

    async def cancel(self, user_id: int, order_id: int) -> None:
        async with self._sessions() as session:
            await self.get_for_user(session, user_id, order_id)
        if not await self._cancel_pending(order_id):
            raise ConflictError("Этот заказ уже нельзя отменить")

    async def _cancel_pending(self, order_id: int) -> bool:
        async with self._sessions.begin() as session:
            changed = await self._transition(
                session, order_id, (OrderStatus.PENDING_PAYMENT,), status=OrderStatus.CANCELLED
            )
            if not changed:
                return False
        await self._void_pending_payments(order_id)
        return True

    async def _void_pending_payments(self, order_id: int) -> None:
        async with self._sessions() as session:
            pending = list(
                await session.scalars(
                    select(Payment).where(Payment.order_id == order_id, Payment.status == PaymentStatus.PENDING)
                )
            )
            await session.execute(
                update(Payment)
                .where(Payment.order_id == order_id, Payment.status == PaymentStatus.PENDING)
                .values(status=PaymentStatus.CANCELLED)
                .execution_options(synchronize_session=False)
            )
            await session.commit()
        for payment in pending:
            try:
                await self._gateways.get(payment.gateway).cancel_payment(payment)
            except DomainError:
                # Harmless: if this invoice gets paid anyway, _apply_payment handles the money.
                logger.info("could not void payment %s", payment.id)

    # ------------------------------------------------------------------ payments

    async def can_accept_stars(self, payment_id: str, user_id: int, stars: int) -> bool:
        """Last check before Telegram charges the customer (pre_checkout_query)."""
        async with self._sessions() as session:
            payment = await session.get(Payment, payment_id)
            if payment is None or payment.gateway != "stars" or payment.user_id != user_id:
                return False
            order = await session.get_one(Order, payment.order_id)
            return (
                payment.status is PaymentStatus.PENDING
                and payment.asset_amount == stars
                and order.status is OrderStatus.PENDING_PAYMENT
                and order.expires_at > utcnow()
            )

    async def confirm_payment(self, gateway: str, confirmation: PaymentConfirmation) -> bool:
        """Register incoming money exactly once. Safe to call any number of times, in parallel too.

        Returns False for a duplicate. Raises LockBusyError if the same payment is being processed
        right now: the caller should ask the payment system to retry.
        """
        async with self._kv.lock(f"payment:{confirmation.payment_id}"):
            async with self._sessions() as session:
                payment = await session.get(Payment, confirmation.payment_id)
                if payment is None or payment.gateway != gateway:
                    logger.error("%s: confirmation for unknown payment %s", gateway, confirmation.payment_id)
                    self._spawn(self._notifier.unmatched_payment(gateway, confirmation))
                    return False
                if payment.external_id and payment.external_id != confirmation.external_id:
                    logger.error("%s: external id mismatch for payment %s", gateway, payment.id)
                    self._spawn(self._notifier.unmatched_payment(gateway, confirmation))
                    return False
                accepted = await self._apply_payment(session, payment, confirmation)
                await session.commit()
                order_id = payment.order_id
        if accepted:
            self._spawn(self._after_external_payment(order_id))
        return accepted

    async def _after_external_payment(self, order_id: int) -> None:
        await self.fulfill(order_id)
        await self._void_pending_payments(order_id)

    async def _apply_payment(
        self, session: AsyncSession, payment: Payment, confirmation: PaymentConfirmation | None
    ) -> bool:
        now = utcnow()
        values: dict[str, Any] = {"status": PaymentStatus.PAID, "paid_at": now}
        if confirmation is not None:
            values["external_id"] = confirmation.external_id
            values["asset_amount"] = confirmation.asset_amount
            values["asset"] = confirmation.asset or payment.asset
        result = await session.execute(
            update(Payment)
            .where(
                Payment.id == payment.id,
                Payment.status.in_([PaymentStatus.PENDING, PaymentStatus.CANCELLED]),
            )
            .values(**values)
            .execution_options(synchronize_session=False)
        )
        if result.rowcount == 0:  # type: ignore[attr-defined]
            return False

        order_updated = await self._transition(
            session,
            payment.order_id,
            (OrderStatus.PENDING_PAYMENT, OrderStatus.CANCELLED),
            status=OrderStatus.PAID,
            paid_at=now,
            payment_method=payment.gateway,
        )
        if not order_updated:
            # Two invoices of one order were paid. Never swallow the money: put it on the balance.
            await session.execute(
                update(Payment)
                .where(Payment.id == payment.id)
                .values(status=PaymentStatus.CREDITED)
                .execution_options(synchronize_session=False)
            )
            await self._credit(
                session, payment.user_id, payment.order_id, BalanceTxKind.OVERPAYMENT, payment.amount,
                f"overpayment:{payment.id}",
            )  # fmt: skip
            self._spawn(self._notifier.overpayment(payment.user_id, payment.order_id, payment.amount))
        await session.refresh(payment)
        return True

    async def poll_payment(self, payment: Payment) -> bool:
        """Ask the payment system about one invoice (manual polling and the worker)."""
        gateway = self._gateways.get(payment.gateway)
        if not gateway.supports_polling or not payment.external_id:
            return False
        confirmation = await gateway.check_payment(payment)
        if confirmation is None:
            return False
        try:
            return await self.confirm_payment(payment.gateway, confirmation)
        except LockBusyError:
            return False

    async def poll_order_payments(self, order_id: int) -> None:
        async with self._sessions() as session:
            payments = list(
                await session.scalars(
                    select(Payment).where(Payment.order_id == order_id, Payment.status == PaymentStatus.PENDING)
                )
            )
        for payment in payments:
            await self.poll_payment(payment)

    # ------------------------------------------------------------------ fulfillment

    async def fulfill(self, order_id: int) -> None:
        async with self._sessions() as session:
            order = await session.get_one(Order, order_id)
        if order.fulfillment_type is FulfillmentType.MANUAL:
            await self._start_manual(order)
            return

        # Claim the order before calling the supplier, so that nobody else can buy the item again.
        async with self._sessions.begin() as session:
            if not await self._transition(session, order_id, (OrderStatus.PAID,), status=OrderStatus.PROCESSING):
                return
        self._spawn(self._notifier.order_paid(order))
        order.status = OrderStatus.PROCESSING
        await self._notifier.order_started(order)
        try:
            result = await self._providers.get(order.provider).create_order(self._request(order))
        except Exception as exc:
            # The outcome is unknown (a timeout may hide a successful purchase), so no blind retries.
            if not isinstance(exc, ProviderError):
                logger.exception("provider %s crashed on order %s", order.provider, order_id)
            await self._hand_over(order_id, f"{type(exc).__name__}: {exc}")
            return
        await self._apply_result(order_id, result)

    async def _start_manual(self, order: Order) -> None:
        async with self._sessions.begin() as session:
            result = await session.execute(
                update(Order)
                .where(Order.id == order.id, Order.status == OrderStatus.PAID, Order.needs_admin.is_(False))
                .values(needs_admin=True)
                .execution_options(synchronize_session=False)
            )
            if result.rowcount == 0:  # type: ignore[attr-defined]
                return
        await self._notifier.manual_order(order)
        await self._notifier.order_started(order)
        if order.provider == "mock" and self._settings.mock_manual_autocomplete_seconds > 0:
            simulated = await self._providers.get("mock").create_order(self._request(order))
            await self._apply_result(order.id, simulated)

    async def poll_provider(self, order_id: int) -> None:
        async with self._sessions() as session:
            order = await session.get_one(Order, order_id)
        if order.status is not OrderStatus.PROCESSING or not order.provider_order_id:
            return
        try:
            result = await self._providers.get(order.provider).check_order_status(order.provider_order_id)
        except ProviderError as exc:
            logger.warning("status check of order %s failed, will retry: %s", order_id, exc)
            return
        await self._apply_result(order_id, result)

    async def _apply_result(self, order_id: int, result: ProviderResult) -> None:
        match result.state:
            case ProviderState.COMPLETED:
                await self.complete(order_id, result.delivery or Delivery(), result.provider_order_id)
            case ProviderState.PENDING:
                values: dict[str, Any] = {"next_check_at": utcnow() + POLL_INTERVAL}
                if result.provider_order_id:
                    values["provider_order_id"] = result.provider_order_id
                if result.delivery:
                    values["delivery"] = result.delivery.dump()
                async with self._sessions.begin() as session:
                    order = await session.get_one(Order, order_id)
                    is_news = result.delivery is not None and order.delivery != result.delivery.dump()
                    changed = await self._transition(session, order_id, OPEN, status=OrderStatus.PROCESSING, **values)
                if changed and is_news and result.delivery:
                    await self._notifier.order_progress(order, result.delivery)
            case ProviderState.FAILED:
                await self._hand_over(order_id, result.error or "Поставщик отклонил заказ")
            case ProviderState.EXPIRED:
                await self.refund(order_id, to_balance=True, reason=result.error or "Услуга не была оказана")

    async def _hand_over(self, order_id: int, error: str) -> None:
        """Auto delivery failed: the paid order becomes a manual task for the admins."""
        async with self._sessions.begin() as session:
            changed = await self._transition(
                session, order_id, OPEN,
                status=OrderStatus.PROCESSING, needs_admin=True, error=error[:1000], next_check_at=None,
            )  # fmt: skip
        if changed:
            async with self._sessions() as session:
                order = await session.get_one(Order, order_id)
            await self._notifier.manual_order(order)
            await self._notifier.order_started(order)

    async def take(self, order_id: int, admin_id: int) -> Order:
        async with self._sessions.begin() as session:
            result = await session.execute(
                update(Order)
                .where(Order.id == order_id, Order.status.in_(OPEN), Order.admin_id.is_(None))
                .values(status=OrderStatus.PROCESSING, admin_id=admin_id)
                .execution_options(synchronize_session=False)
            )
            order = await session.get(Order, order_id)
        if order is None:
            raise NotFoundError("Заказ не найден")
        if result.rowcount == 0:  # type: ignore[attr-defined]
            raise ConflictError("Заказ уже в работе или закрыт")
        self._spawn(self._notifier.order_taken(order))
        return order

    async def complete(
        self,
        order_id: int,
        delivery: Delivery,
        provider_order_id: str | None = None,
        admin_id: int | None = None,
    ) -> bool:
        """Store the goods, pay the referral reward and tell the customer. Returns False if already closed."""
        values: dict[str, Any] = {
            "status": OrderStatus.COMPLETED, "delivery": delivery.dump(), "completed_at": utcnow(),
            "needs_admin": False, "next_check_at": None,
        }  # fmt: skip
        if provider_order_id:
            values["provider_order_id"] = provider_order_id
        if admin_id:
            values["admin_id"] = admin_id
        async with self._sessions.begin() as session:
            if not await self._transition(session, order_id, OPEN, **values):
                return False
            order = await session.get_one(Order, order_id)
            reward = await self._reward_referrer(session, order)
        await self._notifier.order_completed(order, delivery)
        if reward:
            await self._notifier.referral_reward(*reward)
        return True

    # ------------------------------------------------------------------ refunds

    async def refund(self, order_id: int, *, to_balance: bool = False, reason: str | None = None) -> RefundTarget:
        """Return the money: Stars go back through Telegram, everything else to the internal balance."""
        try:
            async with self._kv.lock(f"refund:{order_id}", ttl=60), self._sessions() as session:
                order = await session.get(Order, order_id)
                if order is None:
                    raise NotFoundError("Заказ не найден")
                refundable = (*OPEN, OrderStatus.COMPLETED)
                payment = await session.scalar(
                    select(Payment).where(Payment.order_id == order_id, Payment.status == PaymentStatus.PAID)
                )
                if order.status not in refundable or payment is None:
                    raise ConflictError("По этому заказу возврат невозможен")
                target = RefundTarget.BALANCE
                if not to_balance:
                    target = await self._gateways.get(payment.gateway).refund(payment)

                changed = await self._transition(
                    session, order_id, refundable,
                    status=OrderStatus.REFUNDED, needs_admin=False, next_check_at=None, error=reason,
                )  # fmt: skip
                if not changed:
                    raise ConflictError("По этому заказу возврат уже сделан")
                payment.status = PaymentStatus.REFUNDED
                if target is RefundTarget.BALANCE:
                    await self._credit(
                        session,
                        order.user_id,
                        order_id,
                        BalanceTxKind.REFUND,
                        order.amount,
                        f"refund:order:{order_id}",
                    )
                await self._reverse_referral(session, order_id)
                await session.commit()
        except LockBusyError as exc:
            raise ConflictError("Возврат уже выполняется", "busy") from exc
        await self._notifier.order_refunded(order, target, reason)
        return target

    async def refunded_to(self, order: Order) -> RefundTarget | None:
        if order.status is not OrderStatus.REFUNDED:
            return None
        key = BalanceTransaction.idempotency_key == f"refund:order:{order.id}"
        async with self._sessions() as session:
            credited = await session.scalar(select(BalanceTransaction.id).where(key))
        return RefundTarget.BALANCE if credited else RefundTarget.ORIGINAL

    # ------------------------------------------------------------------ background jobs

    async def run_due_jobs(self) -> None:
        """One worker tick. Also repairs whatever a crash or a lost webhook left behind."""
        now = utcnow()
        async with self._sessions() as session:
            unpaid = list(
                await session.scalars(
                    select(Payment).where(
                        Payment.status == PaymentStatus.PENDING,
                        Payment.gateway.in_([g.code for g in self._gateways.visible() if g.supports_polling]),
                    )
                )
            )
            unfulfilled = await self._ids(
                session,
                Order.status == OrderStatus.PAID,
                Order.needs_admin.is_(False),
                Order.paid_at < now - timedelta(seconds=30),
            )
            due = await self._ids(session, Order.status == OrderStatus.PROCESSING, Order.next_check_at <= now)
            stuck = await self._ids(
                session,
                Order.status == OrderStatus.PROCESSING,
                Order.needs_admin.is_(False),
                Order.admin_id.is_(None),
                Order.provider_order_id.is_(None),
                Order.paid_at < now - STUCK_AFTER,
            )
            expired = await self._ids(session, Order.status == OrderStatus.PENDING_PAYMENT, Order.expires_at <= now)

        for payment in unpaid:
            # Webhooks are the main channel, so one check per 30 seconds and invoice is plenty.
            if await self._kv.hit(f"poll:{payment.id}", 30) == 1 or payment.order_id in expired:
                await self._guard(self.poll_payment(payment))
        for order_id in expired:
            await self._guard(self._expire(order_id))
        for order_id in unfulfilled:
            await self._guard(self.fulfill(order_id))
        for order_id in due:
            if await self._claim_check(order_id):
                await self._guard(self.poll_provider(order_id))
        for order_id in stuck:
            await self._guard(self._hand_over(order_id, "Выдача прервалась. Проверьте заказ у поставщика."))

    async def _expire(self, order_id: int) -> None:
        if await self._cancel_pending(order_id):
            async with self._sessions() as session:
                order = await session.get_one(Order, order_id)
            await self._notifier.order_expired(order)

    async def _claim_check(self, order_id: int) -> bool:
        now = utcnow()
        async with self._sessions.begin() as session:
            result = await session.execute(
                update(Order)
                .where(Order.id == order_id, Order.next_check_at <= now)
                .values(next_check_at=now + POLL_INTERVAL)
                .execution_options(synchronize_session=False)
            )
            return bool(result.rowcount)  # type: ignore[attr-defined]

    @staticmethod
    async def _guard(job: Coroutine[Any, Any, Any]) -> None:
        """One broken order must not stop the others."""
        try:
            await job
        except DomainError as exc:
            logger.warning("background job failed: %s", exc)
        except Exception:
            logger.exception("background job crashed")

    @staticmethod
    async def _ids(session: AsyncSession, *conditions: Any) -> list[int]:
        return list(await session.scalars(select(Order.id).where(*conditions).order_by(Order.id).limit(200)))

    # ------------------------------------------------------------------ helpers

    @staticmethod
    async def _transition(
        session: AsyncSession, order_id: int, allowed: tuple[OrderStatus, ...], **values: Any
    ) -> bool:
        result = await session.execute(
            update(Order)
            .where(Order.id == order_id, Order.status.in_(allowed))
            .values(**values)
            .execution_options(synchronize_session=False)
        )
        return bool(result.rowcount)  # type: ignore[attr-defined]

    @staticmethod
    def _request(order: Order) -> ProviderOrderRequest:
        return ProviderOrderRequest(
            order_id=order.id,
            variant_id=order.variant_id,
            sku=order.sku,
            fulfillment_type=order.fulfillment_type,
            product_title=order.product_title,
            variant_title=order.variant_title,
            input_data=order.input_data,
        )

    @staticmethod
    async def _credit(
        session: AsyncSession, user_id: int, order_id: int, kind: BalanceTxKind, amount: Decimal, key: str
    ) -> None:
        session.add(
            BalanceTransaction(user_id=user_id, order_id=order_id, kind=kind, amount=amount, idempotency_key=key)
        )
        await session.flush()
        await session.execute(
            update(User)
            .where(User.id == user_id)
            .values(balance=User.balance + amount)
            .execution_options(synchronize_session=False)
        )

    async def _reward_referrer(self, session: AsyncSession, order: Order) -> tuple[int, Decimal] | None:
        """Paid on completion, not on payment. Orders paid from the balance earn nothing: that money is a bonus."""
        if order.payment_method in ("balance", "test") or self._settings.referral_percent <= 0:
            return None
        referrer_id = await session.scalar(select(User.referrer_id).where(User.id == order.user_id))
        reward = (order.amount * self._settings.referral_percent / 100).quantize(Decimal("0.0001"), ROUND_DOWN)
        if referrer_id is None or reward <= 0:
            return None
        await self._credit(session, referrer_id, order.id, BalanceTxKind.REFERRAL, reward, f"referral:order:{order.id}")
        return referrer_id, reward

    async def _reverse_referral(self, session: AsyncSession, order_id: int) -> None:
        reward = await session.scalar(
            select(BalanceTransaction).where(BalanceTransaction.idempotency_key == f"referral:order:{order_id}")
        )
        if reward is not None:
            await self._credit(
                session, reward.user_id, order_id, BalanceTxKind.REFERRAL_REVERSAL, -reward.amount,
                f"referral_reversal:order:{order_id}",
            )  # fmt: skip


def validate_input(fields: list[dict[str, Any]], data: dict[str, str]) -> dict[str, str]:
    """Keep only declared fields and check them against the variant's schema."""
    clean: dict[str, str] = {}
    for spec in fields:
        value = data.get(spec["key"], "").strip()
        label = spec["label"]
        if not value:
            if spec.get("required", True):
                raise DomainError(f"Заполните поле «{label}»", "invalid_input", 422)
            continue
        if len(value) > 256 or (spec.get("pattern") and not re.fullmatch(spec["pattern"], value)):
            raise DomainError(f"Проверьте поле «{label}»", "invalid_input", 422)
        clean[spec["key"]] = value
    return clean
