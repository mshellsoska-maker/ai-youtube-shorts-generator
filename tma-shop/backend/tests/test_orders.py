from __future__ import annotations

import asyncio
from datetime import timedelta
from decimal import Decimal
from typing import Any

import pytest
from aiogram.methods import AnswerPreCheckoutQuery, RefundStarPayment, SendPhoto
from sqlalchemy import func, select, update

from app.db import utcnow
from app.fulfillment import mock as mock_module
from app.fulfillment.base import ProviderResult, ProviderState
from app.models import BalanceTransaction, Order, OrderStatus, Payment, PaymentStatus, User
from app.payments.base import PaymentConfirmation
from tests.conftest import ADMIN, ALICE, BOB, Shop

ESIM = "esim:tr:1gb-7d"
MANUAL = "sub:chatgpt:1m"


async def give_balance(shop: Shop, user_id: int, amount: str) -> None:
    await shop.ok("GET", "/me", user_id)
    async with shop.ctx.sessions.begin() as session:
        await session.execute(update(User).where(User.id == user_id).values(balance=Decimal(amount)))


async def rewind(shop: Shop, order_id: int, **values: Any) -> None:
    async with shop.ctx.sessions.begin() as session:
        await session.execute(update(Order).where(Order.id == order_id).values(**values))


# --- Stars ---


async def test_stars_purchase_delivers_once_and_refunds(shop: Shop) -> None:
    order = await shop.order(ESIM)
    payment = await shop.pay(order["id"], "stars")
    assert payment["pay_url"].startswith("https://t.me/$")
    assert (await shop.pay(order["id"], "stars"))["payment_id"] == payment["payment_id"]  # same invoice reopened

    for _ in range(3):  # Telegram may repeat the update
        assert (await shop.stars_paid(payment["payment_id"], order["price"]["stars"], "charge-1")).status_code == 200
    detail = await shop.ok("GET", f"/orders/{order['id']}")
    assert detail["status"] == "completed"
    assert detail["payment_method"] == "stars"
    assert (detail["category"], detail["product_slug"]) == ("esim", "esim-tr")
    assert detail["delivery"]["qr"].startswith("LPA:1$")
    assert len(shop.tg.of(SendPhoto)) == 1

    await shop.press(ADMIN, f"refund_yes:{order['id']}")
    await shop.press(ADMIN, f"refund_yes:{order['id']}")
    refunds = shop.tg.of(RefundStarPayment)
    assert [(r.user_id, r.telegram_payment_charge_id) for r in refunds] == [(ALICE, "charge-1")]
    assert (await shop.ok("GET", f"/orders/{order['id']}"))["refunded_to"] == "original"
    assert (await shop.user(ALICE)).balance == 0


async def test_money_without_an_order_alerts_admins(shop: Shop) -> None:
    await shop.stars_paid("unknown", 50, "charge-x")
    assert any("charge-x" in text and "50 XTR" in text for text in shop.tg.texts(ADMIN))


async def test_pre_checkout_guards_the_payment(shop: Shop) -> None:
    order = await shop.order(ESIM)
    payment = await shop.pay(order["id"], "stars")
    stars = order["price"]["stars"]

    async def ask(user: int, amount: int, payload: str = payment["payment_id"]) -> bool:
        sender = {"id": user, "is_bot": False, "first_name": "x"}
        await shop.update(
            pre_checkout_query={
                "id": "1",
                "from": sender,
                "currency": "XTR",
                "total_amount": amount,
                "invoice_payload": payload,
            }  # fmt: skip
        )
        return shop.tg.of(AnswerPreCheckoutQuery)[-1].ok

    assert await ask(ALICE, stars)
    assert not await ask(BOB, stars)
    assert not await ask(ALICE, 1)
    assert not await ask(ALICE, stars, "unknown")
    await shop.ok("POST", f"/orders/{order['id']}/cancel")
    assert not await ask(ALICE, stars)


# --- crypto ---


async def test_crypto_webhook_is_idempotent_under_concurrency(shop: Shop) -> None:
    order = await shop.order(ESIM)
    await shop.pay(order["id"], "crypto", asset="TON")
    invoice = shop.crypto.invoices[1000]
    assert (invoice["fiat"], invoice["amount"], invoice["accepted_assets"]) == ("USD", "2.52", "TON")
    shop.crypto.pay(1000)

    responses = await asyncio.gather(*(shop.crypto_webhook(invoice) for _ in range(10)))
    assert {r.status_code for r in responses} <= {200, 409}
    assert (await shop.row(order["id"])).status is OrderStatus.COMPLETED
    assert len(shop.tg.of(SendPhoto)) == 1


async def test_database_alone_prevents_double_processing(shop: Shop, monkeypatch: pytest.MonkeyPatch) -> None:
    """Even if the Redis lock expired or Redis was flushed."""

    async def always(*_: object) -> bool:
        return True

    monkeypatch.setattr(shop.ctx.kv, "acquire", always)
    order = await shop.order(ESIM)
    payment = await shop.pay(order["id"], "crypto")
    shop.crypto.pay(1000)
    confirmation = PaymentConfirmation(payment["payment_id"], "1000", "USDT", Decimal(1))
    results = await asyncio.gather(*(shop.ctx.orders.confirm_payment("crypto", confirmation) for _ in range(8)))
    await shop.ctx.drain()
    assert results.count(True) == 1
    assert len(shop.tg.of(SendPhoto)) == 1


async def test_crypto_manual_polling_and_worker(shop: Shop) -> None:
    first, second = await shop.order(ESIM), await shop.order(ESIM)
    await shop.pay(first["id"], "crypto")
    await shop.pay(second["id"], "crypto")
    assert (await shop.ok("POST", f"/orders/{first['id']}/check"))["status"] == "pending_payment"
    shop.crypto.pay(1000)
    await shop.ok("POST", f"/orders/{first['id']}/check")
    assert (await shop.row(first["id"])).status is OrderStatus.COMPLETED

    shop.crypto.pay(1001)  # its webhook never came
    await shop.ctx.orders.run_due_jobs()
    await shop.ctx.drain()
    assert (await shop.row(second["id"])).status is OrderStatus.COMPLETED


async def test_second_payment_of_one_order_goes_to_balance(shop: Shop) -> None:
    order = await shop.order(ESIM)
    stars = await shop.pay(order["id"], "stars")
    await shop.pay(order["id"], "crypto")
    invoice = shop.crypto.pay(1000)
    await shop.stars_paid(stars["payment_id"], order["price"]["stars"], "c1")
    await shop.crypto_webhook(invoice)
    await shop.crypto_webhook(invoice)
    assert (await shop.user(ALICE)).balance == Decimal("2.52")
    async with shop.ctx.sessions() as session:
        statuses = set(await session.scalars(select(Payment.status)))
    assert statuses == {PaymentStatus.PAID, PaymentStatus.CREDITED}


async def test_expired_order_is_cancelled_but_late_money_still_counts(shop: Shop) -> None:
    order = await shop.order(ESIM)
    await shop.pay(order["id"], "crypto")
    invoice = dict(shop.crypto.invoices[1000])
    await rewind(shop, order["id"], expires_at=utcnow() - timedelta(seconds=1))
    assert (await shop.api("POST", f"/orders/{order['id']}/pay", json={"method": "stars"})).status_code == 409
    await shop.ctx.orders.run_due_jobs()
    assert (await shop.row(order["id"])).status is OrderStatus.CANCELLED
    assert 1000 not in shop.crypto.invoices  # the invoice was withdrawn

    await shop.crypto_webhook({**invoice, "status": "paid"})
    assert (await shop.row(order["id"])).status is OrderStatus.COMPLETED


# --- balance and referrals ---


async def test_balance_cannot_be_overspent(shop: Shop) -> None:
    orders = [await shop.order(ESIM) for _ in range(4)]
    assert (await shop.api("POST", f"/orders/{orders[0]['id']}/pay", json={"method": "balance"})).json()[
        "code"
    ] == "insufficient_balance"
    await give_balance(shop, ALICE, "5.10")  # enough for two orders at 2.52
    responses = await asyncio.gather(
        *(shop.api("POST", f"/orders/{o['id']}/pay", json={"method": "balance"}) for o in orders)
    )
    assert sorted(r.status_code for r in responses) == [200, 200, 400, 400]
    assert (await shop.user(ALICE)).balance == Decimal("0.06")


async def test_referral_reward_is_paid_once_and_reversed_on_refund(shop: Shop) -> None:
    alice = await shop.ok("GET", "/me", ALICE)
    code = alice["referral_link"].split("startapp=")[1]
    await shop.ok("GET", "/me", BOB, start_param=code)
    assert (await shop.user(BOB)).referrer_id == ALICE

    order_id = await shop.buy_with_stars("gift:apple:100", BOB)  # 96 + 20% = 115.20
    me = await shop.ok("GET", "/me", ALICE)
    assert (me["invited"], me["earned"], me["balance"]) == (1, "5.76", "5.76")

    # Spending the bonus earns nobody anything.
    order = await shop.order(ESIM, ALICE)
    assert (await shop.pay(order["id"], "balance"))["paid"]
    assert (await shop.row(order["id"])).status is OrderStatus.COMPLETED

    await shop.ctx.orders.refund(order_id)
    assert (await shop.user(ALICE)).balance == Decimal("-2.52")
    async with shop.ctx.sessions() as session:
        total = await session.scalar(
            select(func.sum(BalanceTransaction.amount)).where(BalanceTransaction.user_id == ALICE)
        )
    assert total == Decimal("-2.52")  # the ledger always matches the balance


async def test_referrer_cannot_be_changed_or_self(shop: Shop) -> None:
    code = (await shop.ok("GET", "/me", ALICE))["referral_link"].split("startapp=")[1]
    await shop.ok("GET", "/me", ALICE, start_param=code)
    await shop.ok("GET", "/me", BOB)
    await shop.ok("GET", "/me", BOB, start_param=code)
    assert (await shop.user(ALICE)).referrer_id is None
    assert (await shop.user(BOB)).referrer_id is None


# --- manual delivery ---


async def test_manual_order_through_the_admin_chat(shop: Shop) -> None:
    assert (
        await shop.api("POST", "/orders", json={"variant_id": (await shop.variant(MANUAL)).id, "input": {}})
    ).status_code == 422
    order_id = await shop.buy_with_stars(MANUAL, account="me@example.com")
    assert (await shop.row(order_id)).status is OrderStatus.PAID
    assert any("me@example.com" in text for text in shop.tg.texts(ADMIN))

    await shop.press(BOB, f"take:{order_id}")  # not an admin
    assert (await shop.row(order_id)).status is OrderStatus.PAID
    await shop.press(ADMIN, f"take:{order_id}")
    row = await shop.row(order_id)
    assert (row.status, row.admin_id) == (OrderStatus.PROCESSING, ADMIN)

    await shop.press(ADMIN, f"complete:{order_id}")
    await shop.say(ADMIN, "Готово, <подписка> активна")
    detail = await shop.ok("GET", f"/orders/{order_id}")
    assert detail["status"] == "completed"
    assert detail["delivery"]["note"] == "Готово, <подписка> активна"
    assert any("Готово, &lt;подписка&gt; активна" in text for text in shop.tg.texts(ALICE))
    assert (await shop.api("POST", f"/admin/orders/{order_id}/complete", ADMIN, json={"text": "x"})).status_code == 409


class TestMockManual:
    @pytest.fixture
    def overrides(self) -> dict[str, Any]:
        return {"mock_manual_autocomplete_seconds": 1}

    async def test_mock_completes_manual_orders(self, shop: Shop) -> None:
        order_id = await shop.buy_with_stars(MANUAL, account="me@example.com")
        assert (await shop.row(order_id)).status is OrderStatus.PROCESSING
        await asyncio.sleep(2)
        await rewind(shop, order_id, next_check_at=utcnow())
        await shop.ctx.orders.run_due_jobs()
        assert (await shop.row(order_id)).status is OrderStatus.COMPLETED


# --- auto delivery ---


async def test_otp_shows_number_then_sms(shop: Shop, monkeypatch: pytest.MonkeyPatch) -> None:
    order_id = await shop.buy_with_stars("otp:telegram:gb")
    detail = await shop.ok("GET", f"/orders/{order_id}")
    assert detail["status"] == "processing"
    phone = detail["delivery"]["fields"][0]["value"]
    assert phone.startswith("+44")

    monkeypatch.setattr(mock_module, "SMS_DELAY_SECONDS", 0)
    await rewind(shop, order_id, next_check_at=utcnow())
    await shop.ctx.orders.run_due_jobs()
    fields = (await shop.ok("GET", f"/orders/{order_id}"))["delivery"]["fields"]
    assert fields[0]["value"] == phone
    assert len(fields[1]["value"]) == 6


async def test_undelivered_sms_is_refunded_to_balance(shop: Shop, monkeypatch: pytest.MonkeyPatch) -> None:
    order_id = await shop.buy_with_stars("otp:telegram:gb")

    async def expired(_: str) -> ProviderResult:
        return ProviderResult(ProviderState.EXPIRED, error="SMS не пришло")

    monkeypatch.setattr(shop.ctx.providers.get("mock"), "check_order_status", expired)
    await shop.ctx.orders.poll_provider(order_id)
    row = await shop.row(order_id)
    assert row.status is OrderStatus.REFUNDED
    assert (await shop.ok("GET", f"/orders/{order_id}"))["refunded_to"] == "balance"
    assert (await shop.user(ALICE)).balance == row.amount


async def test_provider_crash_hands_the_order_to_admins(shop: Shop, monkeypatch: pytest.MonkeyPatch) -> None:
    async def crash(_: object) -> ProviderResult:
        raise TimeoutError("supplier timeout")

    monkeypatch.setattr(shop.ctx.providers.get("mock"), "create_order", crash)
    order_id = await shop.buy_with_stars(ESIM)
    row = await shop.row(order_id)
    assert (row.status, row.needs_admin) == (OrderStatus.PROCESSING, True)
    assert any("Автовыдача не сработала" in text for text in shop.tg.texts(ADMIN))
    assert [o["id"] for o in await shop.ok("GET", "/admin/orders", ADMIN, params={"queue": True})] == [order_id]


async def test_worker_recovers_after_a_crash(shop: Shop) -> None:
    paid, stuck = await shop.order(ESIM), await shop.order(ESIM)
    old = utcnow() - timedelta(minutes=10)
    await rewind(shop, paid["id"], status=OrderStatus.PAID, paid_at=old)
    await rewind(shop, stuck["id"], status=OrderStatus.PROCESSING, paid_at=old)
    await shop.ctx.orders.run_due_jobs()
    await shop.ctx.drain()
    assert (await shop.row(paid["id"])).status is OrderStatus.COMPLETED
    # It may have been bought already, so it is never bought again automatically.
    assert (await shop.row(stuck["id"])).needs_admin


async def test_stock_sells_every_key_once(shop: Shop) -> None:
    product = await shop.ok(
        "POST", "/admin/products", ADMIN, json={"category": "giftcards", "slug": "nintendo", "title": "Nintendo"}
    )
    variant = await shop.ok(
        "POST", f"/admin/products/{product['id']}/variants", ADMIN,
        json={"title": "$10", "cost": "9", "fulfillment_type": "auto"},
    )  # fmt: skip
    path = f"/admin/variants/{variant['id']}/stock"
    assert (await shop.api("POST", "/orders", json={"variant_id": variant["id"]})).json()["code"] == "out_of_stock"
    stock = await shop.ok("POST", path, ADMIN, json={"keys": ["AAA", "BBB", "AAA", " "]})
    assert stock == {"added": 2, "available": 2}

    await give_balance(shop, ALICE, "1000")
    orders = [await shop.ok("POST", "/orders", json={"variant_id": variant["id"]}) for _ in range(3)]
    await asyncio.gather(*(shop.pay(o["id"], "balance") for o in orders))
    rows = [await shop.row(o["id"]) for o in orders]
    codes = sorted(r.delivery["fields"][0]["value"] for r in rows if r.delivery)
    assert codes == ["AAA", "BBB"]
    assert sum(r.needs_admin for r in rows) == 1  # paid, but no key left: an admin decides


# --- access and statistics ---


async def test_orders_are_private(shop: Shop) -> None:
    order = await shop.order(ESIM)
    for method, path in [("GET", ""), ("POST", "/check"), ("POST", "/cancel")]:
        assert (await shop.api(method, f"/orders/{order['id']}{path}", BOB)).status_code == 404
    response = await shop.api("POST", f"/orders/{order['id']}/pay", BOB, json={"method": "stars"})
    assert response.status_code == 404
    assert await shop.ok("GET", "/orders", BOB) == []


async def test_disabled_methods_are_listed_as_soon(shop: Shop) -> None:
    methods = {m["code"]: m["status"] for m in await shop.ok("GET", "/payment-methods")}
    assert methods == {
        "stars": "available", "crypto": "available", "balance": "available", "sbp": "soon", "ton_connect": "soon",
    }  # fmt: skip
    order = await shop.order(ESIM)
    response = await shop.api("POST", f"/orders/{order['id']}/pay", json={"method": "sbp"})
    assert response.json()["code"] == "gateway_unavailable"


async def test_statistics_split_by_method(shop: Shop) -> None:
    await shop.buy_with_stars(ESIM)
    order = await shop.order("gift:apple:5")
    await shop.pay(order["id"], "crypto")
    await shop.crypto_webhook(shop.crypto.pay(1000))
    refunded = await shop.buy_with_stars(ESIM)
    await shop.ctx.orders.refund(refunded)

    report = await shop.ok("GET", "/admin/stats", ADMIN, params={"period": "month"})
    assert (report["revenue"], report["profit"], report["orders"]) == ("8.28", "1.38", 2)
    assert {m["gateway"]: m["amount"] for m in report["methods"]} == {"crypto": "5.76", "stars": "2.52"}
    await shop.press(ADMIN, "stats:day")
    assert "$8,28" in shop.tg.texts(ADMIN)[-1]


@pytest.mark.parametrize("text", ["/start", "/paysupport", "/terms"])
async def test_bot_commands_answer(shop: Shop, text: str) -> None:
    await shop.say(BOB, text)
    assert shop.tg.texts(BOB)
    await shop.say(BOB, "/admin")
    assert not any("Управление магазином" in t for t in shop.tg.texts(BOB))
    await shop.say(ADMIN, "/markup 33,5")
    await shop.say(ADMIN, "/admin")
    assert "33,5%" in shop.tg.texts(ADMIN)[-1]
