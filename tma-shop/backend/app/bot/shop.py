"""The shop itself: every button and message of a customer."""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from decimal import Decimal
from html import escape

from aiogram import F, Router
from aiogram.exceptions import TelegramAPIError
from aiogram.filters import Command, CommandStart, StateFilter
from aiogram.fsm.context import FSMContext
from aiogram.fsm.state import State, StatesGroup
from aiogram.types import CallbackQuery, InlineKeyboardMarkup, Message
from sqlalchemy import func, select
from sqlalchemy.orm import joinedload

from app.bot import screens
from app.bot.keyboards import button
from app.bot.middleware import CustomerMiddleware
from app.bot.screens import Screen, Ways
from app.context import AppContext
from app.db import utcnow
from app.errors import DomainError, NotFoundError
from app.models import Category, Order, OrderStatus, Payment, PaymentStatus, Product, ProductVariant, User
from app.payments.base import GatewayStatus
from app.services.orders import validate_input
from app.services.users import REF_PREFIX, referral_stats

logger = logging.getLogger(__name__)
STALE_BUTTON = "Эта кнопка устарела. Откройте магазин заново: /start"
DOUBLE_TAP_SECONDS = 4
LIVE = (OrderStatus.PENDING_PAYMENT, OrderStatus.PAID, OrderStatus.PROCESSING)


class Customer(StatesGroup):
    input = State()  # answering a question about the order: an e-mail, a login
    question = State()  # writing to support


@dataclass(slots=True)
class Call:
    """One pressed button."""

    ctx: AppContext
    user: User
    state: FSMContext
    message: Message
    args: list[str]
    alert: str | None = field(default=None)

    def number(self, index: int = 0) -> int:
        value = int(self.args[index])
        if value < 0:
            raise ValueError(f"unexpected number in a button: {value}")
        return value

    @property
    def is_admin(self) -> bool:
        return self.user.id in self.ctx.settings.admin_ids


Route = Callable[[Call], Awaitable[Screen | None]]
ROUTES: dict[str, Route] = {}


def route(name: str) -> Callable[[Route], Route]:
    def register(handler: Route) -> Route:
        ROUTES[name] = handler
        return handler

    return register


# --- shop window ---


async def home_screen(ctx: AppContext, user: User) -> Screen:
    async with ctx.sessions() as session:
        categories = await session.scalars(
            select(Category).where(Category.is_active.is_(True)).order_by(Category.sort, Category.id)
        )
        live = await session.scalars(
            select(Order).where(Order.user_id == user.id, Order.status.in_(LIVE)).order_by(Order.id.desc()).limit(2)
        )
        is_admin = user.id in ctx.settings.admin_ids
        return screens.home(user, ctx.settings.base_currency, categories.all(), live.all(), is_admin)


@route("home")
async def home(call: Call) -> Screen:
    return await home_screen(call.ctx, call.user)


@route("cat")
async def category(call: Call) -> Screen:
    async with call.ctx.sessions() as session:
        section = await session.get(Category, call.number())
        if section is None or not section.is_active:
            raise NotFoundError("Этого раздела больше нет")
        products = await call.ctx.catalog.list_products(session, section.slug, None)
        return screens.category(section, products, call.number(1))


@route("item")
async def product(call: Call) -> Screen:
    return await product_screen(call, call.number())


@route("again")
async def buy_again(call: Call) -> Screen:
    async with call.ctx.sessions() as session:
        order = await call.ctx.orders.get_for_user(session, call.user.id, call.number())
        variant = await session.get_one(ProductVariant, order.variant_id)
    return await product_screen(call, variant.product_id)


async def product_screen(call: Call, product_id: int) -> Screen:
    ctx = call.ctx
    async with ctx.sessions() as session:
        slug = await session.scalar(select(Product.slug).where(Product.id == product_id))
        item = await ctx.catalog.get_product(session, slug) if slug else None
        if item is None:
            raise NotFoundError("Этот товар больше не продаётся")
        variants = [v for v in item.variants if v.is_active and v.is_available]
        prices = await ctx.catalog.price_all(session, [item])
        sold_out = await ctx.catalog.out_of_stock(session, variants)
    rates = await ctx.rates.get()
    return screens.product(
        item,
        variants,
        {v.id: ctx.rates.quote(prices[v.id], rates) for v in variants},
        sold_out,
        in_stars=not _crypto_assets(ctx),
        for_sale=all(ctx.orders.can_sell(v.provider, call.user.id) for v in variants),
        is_test=any(v.provider == "mock" for v in variants) and not ctx.settings.allow_mock_sales,
    )


# --- checkout ---


def _crypto_assets(ctx: AppContext) -> tuple[str, ...]:
    return ctx.gateways.crypto.assets if ctx.gateways.crypto.status is GatewayStatus.AVAILABLE else ()


def _ways(call: Call, amount: Decimal, provider: str) -> Ways:
    return Ways(
        stars=True,
        assets=_crypto_assets(call.ctx),
        balance=call.user.balance >= amount,
        dry_run=call.is_admin and provider == "mock",
    )


async def _variant(ctx: AppContext, variant_id: int) -> ProductVariant:
    async with ctx.sessions() as session:
        variant = await session.scalar(
            select(ProductVariant)
            .where(ProductVariant.id == variant_id)
            .options(joinedload(ProductVariant.product).joinedload(Product.category))
        )
    if variant is None or not (variant.is_active and variant.is_available and variant.product.is_active):
        raise NotFoundError("Этот товар больше не продаётся")
    return variant


async def _answers(state: FSMContext, variant_id: int) -> dict[str, str]:
    """What the customer has already typed for this very variant."""
    form = (await state.get_data()).get("form") or {}
    return dict(form["answers"]) if form.get("variant") == variant_id else {}


async def _remember(state: FSMContext, variant_id: int, answers: dict[str, str]) -> None:
    # Only this key: an admin may be in the middle of another dialogue.
    await state.update_data(form={"variant": variant_id, "answers": answers})


async def _next_step(call: Call, variant: ProductVariant, error: str | None = None) -> Screen:
    """Ask for the first missing answer, or offer to pay when nothing is missing."""
    answers = await _answers(call.state, variant.id)
    for spec in variant.input_fields:
        if spec["key"] not in answers:
            await call.state.set_state(Customer.input)
            await _remember(call.state, variant.id, answers)
            return screens.ask_input(variant.product, variant, spec, error)
    await call.state.set_state(None)
    async with call.ctx.sessions() as session:
        price = await call.ctx.catalog.price(session, variant, variant.product)
    quote = call.ctx.rates.quote(price, await call.ctx.rates.get())
    ways = _ways(call, price, variant.provider)
    return screens.checkout(variant.product, variant, answers, quote, ways, call.user)


@route("buy")
async def buy(call: Call) -> Screen:
    variant = await _variant(call.ctx, call.number())
    if not call.ctx.orders.can_sell(variant.provider, call.user.id):
        raise DomainError("Этот товар скоро появится в продаже")
    await _remember(call.state, variant.id, {})
    return await _next_step(call, variant)


@route("new")
async def new_order(call: Call) -> Screen | None:
    """The way to pay is chosen: only now does the order appear."""
    variant = await _variant(call.ctx, call.number())
    answers = await _answers(call.state, variant.id)
    if any(spec.get("required", True) and spec["key"] not in answers for spec in variant.input_fields):
        return await _next_step(call, variant)  # the bot was restarted and forgot the answers
    # A nervous double tap must not buy (and take from the balance) twice.
    if await call.ctx.kv.hit(f"tap:{call.user.id}:{call.message.message_id}", DOUBLE_TAP_SECONDS) > 1:
        raise DomainError("Заказ уже создан, подождите пару секунд")
    order = await call.ctx.orders.create(call.user.id, variant.id, answers, call.message.message_id)
    await _remember(call.state, variant.id, {})
    try:
        return await _pay(call, order.id, call.args[1:])
    except DomainError as exc:
        call.alert = exc.message
        return await _choose_payment(call, order)


@route("pay")
async def pay(call: Call) -> Screen | None:
    await call.ctx.orders.attach_checkout(call.number(), call.message.message_id)
    return await _pay(call, call.number(), call.args[1:])


async def _pay(call: Call, order_id: int, way: list[str]) -> Screen | None:
    payment = await call.ctx.orders.pay(call.user.id, order_id, way[0], way[1] if len(way) > 1 else None)
    if payment.status is not PaymentStatus.PENDING:
        return None  # paid at once: OrderService redraws this very message
    return await _invoice(call, order_id, payment)


async def _invoice(call: Call, order_id: int, payment: Payment) -> Screen:
    async with call.ctx.sessions() as session:
        order = await call.ctx.orders.get_for_user(session, call.user.id, order_id)
    minutes = max(1, round((order.expires_at - utcnow()).total_seconds() / 60))
    return screens.invoice(order, payment, minutes)


async def _choose_payment(call: Call, order: Order) -> Screen:
    quote = call.ctx.rates.quote(order.amount, await call.ctx.rates.get())
    return screens.choose_payment(order, quote, _ways(call, order.amount, order.provider))


@route("ways")
async def ways(call: Call) -> Screen:
    async with call.ctx.sessions() as session:
        order = await call.ctx.orders.get_for_user(session, call.user.id, call.number())
    if order.status is not OrderStatus.PENDING_PAYMENT:
        return await _order(call, order)
    return await _choose_payment(call, order)


@route("check")
async def check(call: Call) -> Screen | None:
    order = await call.ctx.orders.check(call.user.id, call.number())
    if order.status is OrderStatus.PENDING_PAYMENT:
        call.alert = "Платёж пока не поступил. Обычно это занимает до минуты, товар придёт сам."
        return None
    # Paid just now: OrderService redraws this very message.
    return None if order.status is OrderStatus.PAID else await _order(call, order)


@route("cancel")
async def cancel(call: Call) -> Screen:
    await call.ctx.orders.cancel(call.user.id, call.number())
    return await _order_by_id(call)


# --- orders ---


@route("orders")
async def orders(call: Call) -> Screen:
    page = call.number()
    mine = Order.user_id == call.user.id
    async with call.ctx.sessions() as session:
        total = await session.scalar(select(func.count()).select_from(Order).where(mine)) or 0
        items = await session.scalars(
            select(Order)
            .where(mine)
            .order_by(Order.id.desc())
            .offset(page * screens.ORDERS_PAGE)
            .limit(screens.ORDERS_PAGE)
        )
        return screens.orders(items.all(), page, total)


@route("order")
async def order_page(call: Call) -> Screen:
    return await _order_by_id(call)


async def _order_by_id(call: Call) -> Screen:
    async with call.ctx.sessions() as session:
        order = await call.ctx.orders.get_for_user(session, call.user.id, call.number())
    return await _order(call, order)


async def _order(call: Call, order: Order) -> Screen:
    if order.status is not OrderStatus.PENDING_PAYMENT:
        refunded_to = await call.ctx.orders.refunded_to(order)
        return screens.order(order, refunded_to, call.ctx.settings.report_timezone)
    async with call.ctx.sessions() as session:
        payment = await session.scalar(
            select(Payment)
            .where(Payment.order_id == order.id, Payment.status == PaymentStatus.PENDING, Payment.pay_url.is_not(None))
            .order_by(Payment.created_at.desc())
            .limit(1)
        )
    return await _invoice(call, order.id, payment) if payment else await _choose_payment(call, order)


@route("goods")
async def show_goods(call: Call) -> None:
    async with call.ctx.sessions() as session:
        order = await call.ctx.orders.get_for_user(session, call.user.id, call.number())
    if not order.delivery or order.status not in (OrderStatus.PROCESSING, OrderStatus.COMPLETED):
        raise DomainError("По этому заказу показать нечего")
    await call.ctx.notifier.send_goods(order)


# --- profile and support ---


@route("me")
async def profile(call: Call) -> Screen:
    settings = call.ctx.settings
    async with call.ctx.sessions() as session:
        stats = await referral_stats(session, call.user.id)
    link = f"https://t.me/{call.ctx.bot_username}?start={REF_PREFIX}{call.user.ref_code}"
    return screens.profile(call.user, settings.base_currency, stats, settings.referral_percent, link)


def support_screen(ctx: AppContext) -> Screen:
    return screens.support(ctx.settings.support_contact, bool(ctx.notifier.admin_chats))


@route("help")
async def support(call: Call) -> Screen:
    return support_screen(call.ctx)


@route("ask")
async def ask_support(call: Call) -> Screen:
    await call.state.set_state(Customer.question)
    return Screen(
        "Напишите вопрос одним сообщением. Можно приложить фото или файл.\n\nЕсли вопрос о заказе, укажите его номер.",
        [[button("‹ Назад", "help")]],
    )


@route("noop")
async def noop(call: Call) -> None:
    return None


@route("gone")
async def gone(call: Call) -> None:
    call.alert = "Этот вариант закончился. Выберите другой или загляните позже."


# --- handlers ---


async def on_button(query: CallbackQuery, ctx: AppContext, user: User, state: FSMContext) -> None:
    data = query.data or ""
    name, *args = data.removeprefix("+").split(":")
    handler = ROUTES.get(name)
    if handler is None or not isinstance(query.message, Message):
        await query.answer(STALE_BUTTON, show_alert=True)
        return
    if (await state.get_state() or "").startswith("Customer:"):
        await state.set_state(None)
    call = Call(ctx, user, state, query.message, args)
    try:
        screen = await handler(call)
    except DomainError as exc:
        await query.answer(exc.message[:200], show_alert=True)
        return
    except (IndexError, ValueError):
        # Only a button of an older version, or a forged one, carries the wrong arguments.
        logger.warning("cannot understand the button %r", data, exc_info=True)
        await query.answer(STALE_BUTTON, show_alert=True)
        return
    try:
        await query.answer(call.alert, show_alert=call.alert is not None)
    except TelegramAPIError as exc:
        logger.info("a button was answered too late: %s", exc)
    if screen is not None:
        await show(ctx, user, screen, None if data.startswith("+") else query.message)


async def show(ctx: AppContext, user: User, screen: Screen, current: Message | None = None) -> None:
    sent = await ctx.pictures.show(user.id, screen, current)
    if screen.checkout_of is not None and sent is not None:
        await ctx.orders.attach_checkout(screen.checkout_of, sent.message_id)


async def on_answer(message: Message, ctx: AppContext, user: User, state: FSMContext) -> None:
    """The customer typed an e-mail or a login for the order."""
    form = (await state.get_data())["form"]
    try:
        variant = await _variant(ctx, form["variant"])
    except NotFoundError as exc:
        await state.set_state(None)
        await message.answer(exc.message)
        return
    answers = dict(form["answers"])
    spec = next((s for s in variant.input_fields if s["key"] not in answers), None)
    error = None
    if spec is not None:
        try:
            answers |= validate_input([spec], {spec["key"]: message.text or ""}) or {spec["key"]: ""}
            await _remember(state, variant.id, answers)
        except DomainError:
            error = f"Это не похоже на «{spec['label']}». Проверьте и отправьте ещё раз."
    call = Call(ctx, user, state, message, [])
    await show(ctx, user, await _next_step(call, variant, error))


async def on_question(message: Message, ctx: AppContext, user: User, state: FSMContext) -> None:
    await state.set_state(None)
    name = f'<a href="tg://user?id={user.id}">{escape(user.first_name)}</a>'
    markup = InlineKeyboardMarkup(inline_keyboard=[[button("Ответить", f"reply:{user.id}", style="primary")]])
    delivered = False
    for chat_id in ctx.notifier.admin_chats:
        try:
            await message.copy_to(chat_id)
            await ctx.bot.send_message(chat_id, f"💬 Вопрос от {name} (ID {user.id})", reply_markup=markup)
            delivered = True
        except TelegramAPIError as exc:
            logger.warning("a question of %s did not reach %s: %s", user.id, chat_id, exc)
    text = "Вопрос отправлен. Ответ придёт в этот чат." if delivered else "Не получилось отправить, попробуйте позже."
    await message.answer(text, reply_markup=InlineKeyboardMarkup(inline_keyboard=[[button("В магазин", "+home")]]))


async def on_text(message: Message, ctx: AppContext, user: User) -> None:
    query = (message.text or "").strip()[:64]
    async with ctx.sessions() as session:
        products = await ctx.catalog.list_products(session, None, query)
    await show(ctx, user, screens.search(query, products))


async def on_other(message: Message) -> None:
    await message.answer("Я понимаю текст и кнопки. Чтобы написать человеку, отправьте /paysupport.")


async def on_start(message: Message, ctx: AppContext, user: User, state: FSMContext) -> None:
    await state.clear()
    await show(ctx, user, await home_screen(ctx, user))


def _command(name: str, *args: str) -> Callable[..., Awaitable[None]]:
    async def handler(message: Message, ctx: AppContext, user: User, state: FSMContext) -> None:
        await state.clear()
        screen = await ROUTES[name](Call(ctx, user, state, message, list(args)))
        if screen is not None:
            await show(ctx, user, screen)

    return handler


async def terms(message: Message, ctx: AppContext) -> None:
    if ctx.settings.terms_url:
        await message.answer(f"Условия использования: {escape(ctx.settings.terms_url)}")
        return
    minutes = ctx.settings.order_ttl_minutes
    await message.answer(
        "<b>Условия</b>\n\n"
        "Магазин продаёт цифровые товары: eSIM, подписки, коды пополнения и номера для SMS. "
        "Товар приходит в этот чат.\n\n"
        f"Цена закрепляется за заказом на {minutes} минут. Если за это время он не оплачен, заказ отменяется.\n\n"
        "Если товар не удалось выдать, деньги возвращаются: Stars на счёт в Telegram, остальное на баланс магазина. "
        "Код, который уже выдан и работает, вернуть нельзя.\n\n"
        "Вопросы по заказам и оплате: /paysupport"
    )


async def own_id(message: Message, user: User) -> None:
    await message.answer(f"Ваш Telegram ID: <code>{user.id}</code>")


def build_shop_router() -> Router:
    router = Router(name="shop")
    router.message.filter(F.chat.type == "private")
    router.callback_query.filter(F.message.chat.type == "private")
    middleware = CustomerMiddleware()
    router.message.middleware(middleware)
    router.callback_query.middleware(middleware)

    router.message.register(on_start, CommandStart())
    router.message.register(_command("orders", "0"), Command("orders"))
    router.message.register(_command("me"), Command("profile"))
    # Telegram requires every bot that takes payments to answer /paysupport and /terms.
    router.message.register(_command("help"), Command("paysupport", "support", "help"))
    router.message.register(terms, Command("terms"))
    router.message.register(own_id, Command("id"))
    router.message.register(on_start, F.text.startswith("/"))
    router.message.register(on_answer, Customer.input, F.text)
    router.message.register(on_question, Customer.question)
    router.message.register(on_text, StateFilter(None), F.text)
    router.message.register(on_other, F.photo | F.sticker | F.voice | F.video | F.video_note | F.audio | F.document)
    router.callback_query.register(on_button)
    return router
