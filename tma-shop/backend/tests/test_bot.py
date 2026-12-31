"""The shop inside the chat: people tap buttons by their names and read what the bot answers."""

from __future__ import annotations

from datetime import timedelta
from decimal import Decimal
from typing import Any

import pytest
from aiogram.methods import RefundStarPayment
from sqlalchemy import select, update

from app.db import utcnow
from app.models import Order, OrderStatus, User
from app.services.app_settings import get_markup
from tests.conftest import ADMIN, ALICE, BOB, Shop


async def _set_balance(shop: Shop, user: int, amount: str) -> None:
    async with shop.ctx.sessions() as session:
        await session.execute(update(User).where(User.id == user).values(balance=Decimal(amount)))
        await session.commit()


async def _orders(shop: Shop, user: int = ALICE) -> list[Order]:
    async with shop.ctx.sessions() as session:
        return list(await session.scalars(select(Order).where(Order.user_id == user).order_by(Order.id)))


# --- buying ---


async def test_esim_for_stars_in_one_message(shop: Shop) -> None:
    alice = shop.phone()
    home = await alice.say("/start")
    assert home.text.startswith("User100, ваш баланс $0")
    assert "Управление магазином" not in home.buttons
    await alice.tap("eSIM")
    await alice.tap("Турция")
    assert len(alice.chat) == 1, "browsing must not flood the chat"
    assert home.photo and home.photo.endswith("/esim-tr.jpg")
    assert not await _orders(shop)
    await alice.tap("1 ГБ")
    assert "К оплате $2,52 или 194 ⭐" in home.text
    assert not await _orders(shop), "an order appears only when a way to pay is chosen"
    await alice.tap("Stars: 194 ⭐")
    assert "Цена закреплена на 30 минут" in home.text

    await alice.pay_stars()
    assert "Готово. Товар пришёл следующим сообщением." in home.text
    assert not home.rows, "nothing is left to pay twice"
    goods = alice.last
    assert goods.photo == "esim-1.png"
    assert "✅ eSIM Турция, 1 ГБ" in goods.text
    install, copy, *_ = [button for row in goods.rows for button in row]
    assert install.url and install.url.startswith(
        "https://esimsetup.apple.com/esim_qrcode_provisioning?carddata=LPA%3A1%24"
    )
    assert copy.copy_text is not None

    before = len(alice.chat)
    await alice.tap("Купить ещё")
    assert len(alice.chat) == before + 1, "the goods stay in the chat"
    assert goods.photo == "esim-1.png"
    assert alice.last.text.startswith("eSIM Турция")


async def test_crypto_with_a_check_button(shop: Shop) -> None:
    alice = shop.phone()
    await alice.say("steam")
    await alice.tap("Steam")
    await alice.tap("$10")
    assert "Напишите сюда: логин Steam" in alice.last.text
    await alice.say("бла бла")
    assert "Это не похоже на «Логин Steam»" in alice.last.text
    await alice.say("gabe_n")
    assert "Логин: gabe_n" in alice.last.text
    await alice.tap("USDT")
    checkout = alice.last
    assert "Оплатить" in checkout.buttons[0]
    assert (await alice.tap("Я оплатил") or "").startswith("Платёж пока не поступил")
    shop.crypto.pay(next(iter(shop.crypto.invoices)))
    assert await alice.tap("Я оплатил") is None
    assert "Кошелёк gabe_n пополнен" in alice.last.text
    assert not checkout.rows


async def test_balance_pays_at_once(shop: Shop) -> None:
    alice = shop.phone()
    await alice.say("/start")
    await _set_balance(shop, ALICE, "3")
    await alice.say("турция")
    await alice.tap("Турция")
    await alice.tap("3 ГБ")
    assert "На балансе $3, для этого заказа не хватает" in alice.last.text
    assert not any("С баланса" in name for name in alice.last.buttons)
    await alice.tap("Назад")
    await alice.tap("1 ГБ")
    await alice.tap("С баланса: $2,52")
    assert "✅ eSIM Турция" in alice.last.text
    assert (await shop.user(ALICE)).balance == Decimal("0.48")


async def test_double_tap_buys_once(shop: Shop) -> None:
    alice = shop.phone()
    await alice.say("/start")
    await _set_balance(shop, ALICE, "10")
    await alice.say("турция")
    await alice.tap("Турция")
    await alice.tap("1 ГБ")
    checkout, button = alice.button("С баланса")
    assert await alice.tap_data(checkout, button.callback_data or "") is None
    assert await alice.tap_data(checkout, button.callback_data or "") == "Заказ уже создан, подождите пару секунд"
    assert len(await _orders(shop)) == 1
    assert (await shop.user(ALICE)).balance == Decimal("7.48")


async def test_another_way_to_pay_and_cancel(shop: Shop) -> None:
    alice = shop.phone()
    await alice.say("/start")
    await alice.tap("eSIM")
    await alice.tap("Турция")
    await alice.tap("1 ГБ")
    await alice.tap("TON")
    await alice.tap("Другой способ")
    await alice.tap("Stars: 194 ⭐")
    assert "Я оплатил" not in alice.last.buttons
    assert len(await _orders(shop)) == 1
    await alice.tap("Отменить")
    assert "Заказ отменён, деньги не списаны" in alice.last.text
    assert (await _orders(shop))[0].status is OrderStatus.CANCELLED
    await alice.tap("Заказать снова")
    assert "1 ГБ, 7 дней" in alice.last.buttons[0]


async def test_expired_order_loses_its_pay_button(shop: Shop) -> None:
    alice = shop.phone()
    await alice.say("/start")
    await alice.tap("eSIM")
    await alice.tap("Турция")
    await alice.tap("1 ГБ")
    await alice.tap("Stars")
    async with shop.ctx.sessions() as session:
        await session.execute(update(Order).values(expires_at=utcnow() - timedelta(minutes=1)))
        await session.commit()
    await shop.ctx.orders.run_due_jobs()
    assert "Заказ отменён" in alice.last.text
    assert not any("Оплатить" in name for name in alice.last.buttons)


async def test_number_for_sms_arrives_before_the_code(shop: Shop, monkeypatch: pytest.MonkeyPatch) -> None:
    alice = shop.phone()
    await alice.say("/start")
    await alice.tap("SMS-номера")
    await alice.tap("Telegram")
    await alice.tap("Великобритания")
    await alice.tap("Stars")
    await alice.pay_stars()
    assert "⏳" in alice.last.text
    assert "Номер: +44" in alice.last.text
    assert alice.last.buttons == ["Скопировать номер"]
    monkeypatch.setattr("app.fulfillment.mock.SMS_DELAY_SECONDS", 0)
    await shop.ctx.orders.poll_provider(1)
    assert "Код из SMS:" in alice.last.text


async def test_subscription_goes_to_the_operator(shop: Shop) -> None:
    alice, admin = shop.phone(), shop.phone(ADMIN)
    await admin.say("/start")
    await alice.say("/start")
    await alice.tap("Подписки")
    await alice.tap("Claude")
    await alice.tap("1 месяц")
    await alice.say("me@example.com")
    checkout = alice.last
    await alice.tap("Stars")
    await alice.pay_stars()
    assert "Оператор выполнит заказ" in checkout.text
    await admin.tap("Взять в работу")
    assert "взяли в работу" in alice.last.text
    await admin.tap("Отправить товар клиенту")
    await admin.say("Готово, подписка активна")
    assert "Готово, подписка активна" in alice.last.text


async def test_refund_offers_to_order_again(shop: Shop) -> None:
    alice, admin = shop.phone(), shop.phone(ADMIN)
    await alice.say("/start")
    await alice.tap("Подписки")
    await alice.tap("Claude")
    await alice.tap("1 месяц")
    await alice.say("me@example.com")
    await alice.tap("Stars")
    await alice.pay_stars()
    await admin.tap("Вернуть деньги")
    await admin.tap("Да, вернуть деньги")
    assert shop.tg.of(RefundStarPayment)
    assert "вернули" in alice.last.text
    await alice.say("/orders")
    await alice.tap("Claude Pro")
    assert "Stars вернулись на ваш счёт" in alice.last.text


# --- goods of the test supplier ---


@pytest.fixture
def guarded(overrides: dict[str, Any]) -> None:
    overrides["allow_mock_sales"] = False


@pytest.mark.usefixtures("guarded")
async def test_customers_cannot_pay_for_test_goods(shop: Shop) -> None:
    alice = shop.phone()
    await alice.say("/start")
    await alice.tap("eSIM")
    await alice.tap("Турция")
    assert "Скоро в продаже" in alice.last.text
    assert alice.last.buttons == ["‹ Назад"]
    variant = await shop.variant("esim:tr:1gb-7d")
    # A button from an old message or a request past the bot must not get through either.
    assert await alice.tap_data(alice.last, f"buy:{variant.id}") == "Этот товар скоро появится в продаже"
    assert await alice.tap_data(alice.last, f"new:{variant.id}:stars") == "Этот товар скоро появится в продаже"
    response = await shop.api("POST", "/orders", json={"variant_id": variant.id, "input": {}})
    assert response.status_code == 409
    assert not await _orders(shop)


@pytest.mark.usefixtures("guarded")
async def test_admin_tries_a_purchase_without_money(shop: Shop) -> None:
    admin = shop.phone(ADMIN)
    await admin.say("/start")
    await admin.tap("eSIM")
    await admin.tap("Турция")
    assert "Тестовый товар" in admin.last.text
    await admin.tap("1 ГБ")
    await admin.tap("Проверить без оплаты")
    assert "MOCK" in admin.last.text or admin.last.photo == "esim-1.png"
    report = await shop.ok("GET", "/admin/stats?period=day", ADMIN)
    assert (report["orders"], report["methods"]) == (0, []), "a rehearsal is not revenue"


async def test_only_admins_skip_the_payment(shop: Shop) -> None:
    alice = shop.phone()
    await alice.say("/start")
    variant = await shop.variant("esim:tr:1gb-7d")
    assert await alice.tap_data(alice.last, f"new:{variant.id}:test")
    assert [order.status for order in await _orders(shop)] == [OrderStatus.PENDING_PAYMENT]
    response = await shop.api("POST", "/orders/1/pay", json={"method": "test"})
    assert not response.is_success


# --- around the shop ---


async def test_friend_link_and_profile(shop: Shop) -> None:
    alice, bob = shop.phone(), shop.phone(BOB)
    await alice.say("/start")
    await alice.tap("Баланс")
    code = (await shop.user(ALICE)).ref_code
    assert f"https://t.me/test_shop_bot?start=ref_{code}" in alice.last.text
    await bob.say(f"/start ref_{code}")
    assert (await shop.user(BOB)).referrer_id == ALICE
    await bob.tap("eSIM")
    await bob.tap("Турция")
    await bob.tap("1 ГБ")
    await bob.tap("Stars")
    await bob.pay_stars()
    assert "Ваш друг сделал покупку: +$0,13" in alice.last.text


async def test_search_and_strange_messages(shop: Shop) -> None:
    alice = shop.phone()
    assert "ничего не нашлось" in (await alice.say("<b>щщщ")).text
    assert any("Steam" in name for name in (await alice.say("стим steam")).buttons) or alice.last.buttons
    await alice.send(sticker={
        "file_id": "1", "file_unique_id": "1", "width": 1, "height": 1,
        "is_animated": False, "is_video": False, "type": "regular",
    })  # fmt: skip
    assert "/paysupport" in alice.last.text
    assert "устарела" in (await alice.tap_data(alice.last, "from-an-old-version:1") or "")
    assert (await alice.say("/id")).text == f"Ваш Telegram ID: {ALICE}"
    assert "возвращаются" in (await alice.say("/terms")).text


async def test_broken_buttons_do_not_break_the_bot(shop: Shop) -> None:
    alice, bob = shop.phone(), shop.phone(BOB)
    await alice.say("/start")
    await alice.tap("eSIM")
    await alice.tap("Турция")
    await alice.tap("1 ГБ")
    await alice.tap("Stars")
    await bob.say("/start")
    for data in ("order:1", "goods:1", "cancel:1", "ways:1", "check:1", "pay:1:stars", "again:1"):
        assert await bob.tap_data(bob.last, data), f"{data} opened someone else's order"
    for data in ("item:999", "cat:999:0", "buy:999", "order", "item:abc", "cat:1:-5", "orders:-1", "new:1", "pay:1"):
        assert await bob.tap_data(bob.last, data), data
    assert (await _orders(shop))[0].status is OrderStatus.PENDING_PAYMENT


async def test_banned_customer(shop: Shop) -> None:
    alice = shop.phone()
    await alice.say("/start")
    async with shop.ctx.sessions() as session:
        await session.execute(update(User).where(User.id == ALICE).values(is_banned=True))
        await session.commit()
    assert await alice.tap("eSIM") == "Доступ к магазину закрыт."
    count = len(alice.chat)
    await alice.say("/start")
    assert len(alice.chat) == count


async def test_question_to_support_and_back(shop: Shop) -> None:
    alice, admin = shop.phone(), shop.phone(ADMIN)
    await alice.say("/paysupport")
    await alice.tap("Задать вопрос")
    await alice.send(photo=[{"file_id": "1", "file_unique_id": "1", "width": 1, "height": 1}])
    assert "Вопрос отправлен" in alice.last.text
    assert f"ID {ALICE}" in admin.last.text
    await admin.tap("Ответить")
    shop.tg.chats[ADMIN].append(type(admin.last)(1, "Всё починили"))
    await shop.say(ADMIN, "Всё починили")
    assert [bubble.text for bubble in alice.chat[-2:]] == ["💬 Ответ поддержки:", "Всё починили"]


async def test_lost_picture_is_sent_again(shop: Shop) -> None:
    alice = shop.phone()
    await alice.say("/start")
    shop.tg.files.clear()  # e.g. the owner moved the shop to another bot
    await alice.tap("eSIM")
    await alice.say("/start")
    assert alice.last.photo and alice.last.photo.endswith("/home.jpg")
    alice.chat.clear()  # the person cleared the chat
    await alice.say("/profile")
    assert "Баланс" in alice.last.text


# --- the owner's side ---


async def test_owner_sells_own_keys(shop: Shop) -> None:
    admin, alice = shop.phone(ADMIN), shop.phone()
    await admin.say("/start")
    await admin.tap("Управление магазином")
    await admin.tap("Товары и цены")
    await admin.tap("Игры")
    await admin.tap("Добавить свой товар")
    await admin.say("Xbox <Game> Pass")
    await admin.tap("Описание")
    await admin.say("Подписка на игры")
    await admin.tap("Добавить вариант")
    await admin.say("1 месяц")
    assert "Нужно число" in (await admin.say("дорого")).text
    await admin.say("10")
    await admin.tap("Сразу, из моих кодов")
    assert "Покупатель платит: $12" in admin.last.text
    await alice.say("xbox")
    await alice.tap("Xbox")
    assert await alice.tap("закончился")

    await admin.tap("Загрузить коды")
    await admin.say("KEY-1\nKEY-2\nKEY-1")
    assert admin.last.text.startswith("Добавлено кодов: 2. В наличии: 2.")
    await admin.tap("Загрузить коды")
    shop.tg.document = "KEY-2\r\nKEY-3\r\n".encode("utf-8-sig")
    await admin.send(document={"file_id": "doc", "file_unique_id": "1", "file_name": "keys.txt", "file_size": 20})
    assert admin.last.text.startswith("Добавлено кодов: 1. В наличии: 3.")

    await alice.say("xbox")
    await alice.tap("Xbox")
    await alice.tap("1 месяц")
    await alice.tap("Stars")
    await alice.pay_stars()
    assert "KEY-1" in alice.last.text


async def test_owner_sells_a_service(shop: Shop) -> None:
    admin, alice = shop.phone(ADMIN), shop.phone()
    await admin.say("/admin")
    await admin.tap("Товары и цены")
    await admin.tap("Подписки")
    await admin.tap("Добавить свой товар")
    await admin.say("Notion Plus")
    await admin.tap("Добавить вариант")
    await admin.say("1 год")
    await admin.say("80,5")
    await admin.tap("Вручную, через меня")
    await admin.say("Email в Notion")
    assert "Выдача: вручную" in admin.last.text
    await alice.say("notion")
    await alice.tap("Notion")
    await alice.tap("1 год")
    assert "email в Notion" in alice.last.text
    await alice.say("me@example.com")
    await alice.tap("Stars")
    await alice.pay_stars()
    assert "me@example.com" in admin.last.text


async def test_owner_changes_prices_and_hides_goods(shop: Shop) -> None:
    admin, alice = shop.phone(ADMIN), shop.phone()
    await admin.say("/admin")
    await admin.tap("Наценка")
    assert "от 0 до 1000" in (await admin.say("-5")).text
    await admin.say("50%")
    async with shop.ctx.sessions() as session:
        assert await get_markup(session, shop.ctx.settings) == 50
    await admin.say("/admin")
    await admin.tap("Товары и цены")
    await admin.tap("eSIM")
    await admin.tap("eSIM Турция")
    await admin.tap("Наценка")
    await admin.say("100")
    assert "1 ГБ: $4,20" in " ".join(admin.last.buttons)
    await admin.tap("1 ГБ")
    await admin.tap("Скрыть")
    assert "Вариант скрыт" in admin.last.text
    await alice.say("турция")
    await alice.tap("Турция")
    assert not any(name.startswith("1 ГБ") for name in alice.last.buttons)
    await admin.tap("Назад")
    await admin.tap("Скрыть")
    assert "ничего не нашлось" in (await alice.say("турция")).text


@pytest.mark.parametrize("data", ["admin", "g_all", "g_cat:1:0", "g_item_hide:1", "form:shop:0:markup", "sync"])
async def test_customers_have_no_owner_buttons(shop: Shop, data: str) -> None:
    alice = shop.phone()
    await alice.say("/start")
    assert "устарела" in (await alice.tap_data(alice.last, data) or "")
    await alice.say("5")
    async with shop.ctx.sessions() as session:
        assert await get_markup(session, shop.ctx.settings) == 20


async def test_every_product_opens(shop: Shop) -> None:
    """Captions, buttons and texts of the whole catalogue fit into Telegram's limits."""
    alice = shop.phone(ADMIN)
    await alice.say("/start")
    async with shop.ctx.sessions() as session:
        products = await shop.ctx.catalog.list_products(session, None, None)
    assert len(products) == 25
    for product in products:
        assert await alice.tap_data(alice.last, f"item:{product.id}") is None
        assert alice.last.photo and alice.last.photo.endswith(f"/{product.slug}.jpg")
        await alice.tap_data(alice.last, next(b.callback_data for r in alice.last.rows for b in r if b.callback_data))
