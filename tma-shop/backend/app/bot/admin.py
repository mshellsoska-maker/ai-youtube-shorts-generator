from __future__ import annotations

from decimal import Decimal, InvalidOperation

from aiogram import F, Router
from aiogram.exceptions import TelegramAPIError
from aiogram.filters import Command, CommandObject
from aiogram.fsm.context import FSMContext
from aiogram.fsm.state import State, StatesGroup
from aiogram.types import CallbackQuery, ForceReply, Message
from sqlalchemy import func, select

from app.bot import keyboards
from app.bot.manage import is_answer, mock_sections
from app.bot.screens import STATUS
from app.bot.text import money, percent, safe
from app.context import AppContext
from app.errors import DomainError
from app.fulfillment.base import Delivery
from app.models import Order, OrderStatus
from app.payments.base import RefundTarget
from app.services.app_settings import get_markup, set_markup
from app.services.notifier import GATEWAY_TITLES, describe_order
from app.services.stats import RevenueReport, revenue_report

IN_QUEUE = (Order.needs_admin.is_(True), Order.status.in_([OrderStatus.PAID, OrderStatus.PROCESSING]))


class CompleteOrder(StatesGroup):
    waiting_for_result = State()


class Support(StatesGroup):
    answering = State()


def build_admin_router(admin_ids: list[int]) -> Router:
    router = Router(name="admin")
    is_admin = F.from_user.id.in_(set(admin_ids))
    router.message.filter(is_admin)
    router.callback_query.filter(is_admin)

    async def send_menu(message: Message, ctx: AppContext) -> None:
        async with ctx.sessions() as session:
            markup = await get_markup(session, ctx.settings)
            waiting = await session.scalar(select(func.count()).select_from(Order).where(*IN_QUEUE)) or 0
        lines = [
            "<b>Управление магазином</b>",
            f"Наценка: {percent(markup)}",
            "",
            "/order 15 покажет заказ по номеру",
        ]
        test = await mock_sections(ctx)
        if test and not ctx.settings.allow_mock_sales:
            lines += ["", f"⚠️ Товары пока тестовые: {safe(', '.join(test))}. Покупатели их купить не могут."]
        await message.answer("\n".join(lines), reply_markup=keyboards.admin_menu(waiting))

    @router.message(Command("admin"))
    async def menu(message: Message, ctx: AppContext) -> None:
        await send_menu(message, ctx)

    @router.callback_query(F.data == "admin")
    async def menu_button(query: CallbackQuery, ctx: AppContext) -> None:
        await query.answer()
        if isinstance(query.message, Message):
            await send_menu(query.message, ctx)

    @router.message(Command("cancel"))
    async def cancel(message: Message, state: FSMContext) -> None:
        await state.clear()
        await message.answer("Ввод отменён.")

    @router.message(Command("markup"))
    async def markup_command(message: Message, command: CommandObject, ctx: AppContext) -> None:
        try:
            value = Decimal((command.args or "").strip().rstrip("%").replace(",", "."))
        except InvalidOperation:
            value = Decimal(-1)
        if not value.is_finite() or not 0 <= value <= 1000:
            await message.answer("Укажите процент от 0 до 1000, например: /markup 25")
            return
        async with ctx.sessions() as session:
            await set_markup(session, value)
        await message.answer(f"Наценка теперь {percent(value)}. Цены в магазине уже пересчитаны.")

    async def send_sync(message: Message, ctx: AppContext) -> None:
        reports = await ctx.catalog.sync_all()
        lines = [
            f"{r.section} ({r.provider}): новых {r.created}, обновлено {r.updated}, снято {r.withdrawn}"
            for r in reports
        ]
        await message.answer("Каталог обновлён\n" + "\n".join(lines))

    @router.message(Command("sync"))
    async def sync(message: Message, ctx: AppContext) -> None:
        await send_sync(message, ctx)

    @router.callback_query(F.data == "sync")
    async def sync_button(query: CallbackQuery, ctx: AppContext) -> None:
        await query.answer("Обновляю")
        if isinstance(query.message, Message):
            await send_sync(query.message, ctx)

    @router.message(Command("order"))
    async def order_card(message: Message, command: CommandObject, ctx: AppContext) -> None:
        order = None
        if command.args and command.args.strip().isdecimal():
            async with ctx.sessions() as session:
                order = await session.get(Order, int(command.args))
        if order is None:
            await message.answer("Заказ не найден. Пример: /order 15")
            return
        is_open = order.status in (OrderStatus.PAID, OrderStatus.PROCESSING)
        keyboard = keyboards.manual_order(order) if is_open else None
        if order.status is OrderStatus.COMPLETED:
            keyboard = keyboards.confirm_refund(order.id)
        await message.answer(f"{describe_order(order)}\nСтатус: {STATUS[order.status]}", reply_markup=keyboard)

    @router.callback_query(F.data.startswith("stats:"))
    async def stats(query: CallbackQuery, ctx: AppContext) -> None:
        period = (query.data or "").split(":")[1]
        async with ctx.sessions() as session:
            report = await revenue_report(session, period, ctx.settings.report_timezone)
        await _reply(query, format_report(report, period, ctx.settings.base_currency))

    @router.callback_query(F.data == "queue")
    async def queue(query: CallbackQuery, ctx: AppContext) -> None:
        async with ctx.sessions() as session:
            orders = list(await session.scalars(select(Order).where(*IN_QUEUE).order_by(Order.id).limit(10)))
        if not orders:
            await _reply(query, "Очередь пуста.")
            return
        await query.answer()
        if isinstance(query.message, Message):
            for order in orders:
                await query.message.answer(describe_order(order), reply_markup=keyboards.manual_order(order))

    @router.callback_query(F.data.startswith("take:"))
    async def take(query: CallbackQuery, ctx: AppContext) -> None:
        try:
            order = await ctx.orders.take(_order_id(query), query.from_user.id)
        except DomainError as exc:
            await query.answer(exc.message, show_alert=True)
            return
        await query.answer("Заказ ваш")
        if isinstance(query.message, Message):
            await query.message.edit_text(
                f"{describe_order(order)}\n\n👤 В работе: {query.from_user.mention_html()}",
                reply_markup=keyboards.manual_order(order),
            )

    @router.callback_query(F.data.startswith("complete:"))
    async def complete(query: CallbackQuery, state: FSMContext) -> None:
        order_id = _order_id(query)
        await state.set_state(CompleteOrder.waiting_for_result)
        await state.update_data(order_id=order_id)
        await query.answer()
        if isinstance(query.message, Message):
            # ForceReply makes this work in groups too, where bots only see replies to their messages.
            await query.message.answer(
                f"{query.from_user.mention_html()}, ответьте на это сообщение данными для клиента по заказу "
                f"№{order_id}: текстом, фото или файлом. Клиент получит их сразу.\n/cancel — отменить",
                reply_markup=ForceReply(selective=True),
            )

    @router.message(CompleteOrder.waiting_for_result, is_answer)
    async def deliver(message: Message, state: FSMContext, ctx: AppContext) -> None:
        order_id = int((await state.get_data())["order_id"])
        async with ctx.sessions() as session:
            order = await session.get_one(Order, order_id)
        if order.status not in (OrderStatus.PAID, OrderStatus.PROCESSING):
            await state.clear()
            await message.answer(f"Заказ №{order_id} уже закрыт, клиенту ничего не отправлено.")
            return
        note = message.text or message.caption or ""
        if message.text is None:
            try:
                await message.copy_to(order.user_id)
            except TelegramAPIError as exc:
                await message.answer(f"Файл не доставлен клиенту ({exc.message}). Отправьте данные текстом.")
                return
            note = f"{note}\n\nФайл отправлен вам в чат с ботом.".strip()
        completed = await ctx.orders.complete(order_id, Delivery(note=note), admin_id=message.from_user.id)  # type: ignore[union-attr]
        await state.clear()
        await message.answer(f"Заказ №{order_id} выполнен." if completed else f"Заказ №{order_id} уже закрыт.")

    @router.callback_query(F.data.startswith("reply:"))
    async def ask_reply(query: CallbackQuery, state: FSMContext) -> None:
        await state.set_state(Support.answering)
        await state.update_data(reply_to=_order_id(query))
        await query.answer()
        if isinstance(query.message, Message):
            await query.message.answer(
                f"{query.from_user.mention_html()}, ответьте на это сообщение: текст, фото или файл уйдёт клиенту.\n"
                "/cancel отменит ввод",
                reply_markup=ForceReply(selective=True),
            )

    @router.message(Support.answering, is_answer)
    async def reply(message: Message, state: FSMContext, ctx: AppContext) -> None:
        customer = int((await state.get_data())["reply_to"])
        await state.set_state(None)
        try:
            await ctx.bot.send_message(customer, "💬 Ответ поддержки:")
            await message.copy_to(customer)
        except TelegramAPIError as exc:
            await message.answer(f"Не доставлено: {safe(exc.message)}. Возможно, клиент остановил бота.")
            return
        await message.answer("Ответ отправлен клиенту.")

    @router.callback_query(F.data.startswith("refund:"))
    async def ask_refund(query: CallbackQuery) -> None:
        order_id = _order_id(query)
        await query.answer()
        if isinstance(query.message, Message):
            await query.message.answer(
                f"Вернуть деньги за заказ №{order_id}?", reply_markup=keyboards.confirm_refund(order_id)
            )

    @router.callback_query(F.data.startswith("refund_no:"))
    async def refund_no(query: CallbackQuery) -> None:
        await _finish(query, "Возврат отменён.")

    @router.callback_query(F.data.startswith("refund_yes:"))
    async def refund_yes(query: CallbackQuery, ctx: AppContext) -> None:
        order_id = _order_id(query)
        try:
            target = await ctx.orders.refund(order_id)
        except DomainError as exc:
            await query.answer(exc.message[:200], show_alert=True)
            return
        where = "Stars вернулись клиенту" if target is RefundTarget.ORIGINAL else "сумма зачислена на баланс клиента"
        await _finish(query, f"Возврат по заказу №{order_id} сделан: {where}.")

    return router


def format_report(report: RevenueReport, period: str, currency: str) -> str:
    title = "Выручка за сегодня" if period == "day" else "Выручка за месяц"
    lines = [
        f"<b>{title}: {money(report.revenue, currency)}</b>",
        f"Прибыль: {money(report.profit, currency)}",
        "",
    ]
    for row in report.methods:
        native = "" if row.gateway == "balance" else f" ({row.asset_amount.normalize():f} {row.asset})"
        name = GATEWAY_TITLES.get(row.gateway, row.gateway)
        name = name[:1].upper() + name[1:]
        lines.append(f"{name}: {money(row.amount, currency)}{native}, заказов: {row.count}")
    return "\n".join(lines if report.methods else [*lines, "Оплат пока не было."])


def _order_id(query: CallbackQuery) -> int:
    return int((query.data or "").split(":")[1])


async def _reply(query: CallbackQuery, text: str) -> None:
    await query.answer()
    if isinstance(query.message, Message):
        await query.message.answer(text)


async def _finish(query: CallbackQuery, text: str) -> None:
    await query.answer()
    if isinstance(query.message, Message):
        await query.message.edit_text(text)
