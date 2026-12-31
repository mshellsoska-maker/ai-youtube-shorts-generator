"""The owner's side of the catalogue: prices, visibility, own goods and keys, all inside the chat."""

from __future__ import annotations

import uuid
from collections.abc import Awaitable, Callable
from decimal import Decimal, InvalidOperation
from typing import Any

from aiogram import F, Router
from aiogram.filters import StateFilter
from aiogram.fsm.context import FSMContext
from aiogram.fsm.state import State, StatesGroup
from aiogram.types import CallbackQuery, InlineKeyboardMarkup, Message
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.bot.keyboards import Row, button, pack, pages
from app.bot.text import clip, money, percent, safe
from app.context import AppContext
from app.errors import DomainError, NotFoundError
from app.models import Category, FulfillmentType, Product, ProductVariant
from app.schemas import InputField, ProductCreateIn, VariantCreateIn
from app.services import goods
from app.services.app_settings import get_markup, set_markup
from app.services.catalog import refresh_search_text

PAGE = 12
CANCEL_HINT = "\n\n/cancel отменит ввод."
Card = tuple[str, list[Row]]


class Form(StatesGroup):
    value = State()


# --- cards ---


async def sections_card(ctx: AppContext) -> Card:
    async with ctx.sessions() as session:
        sections = await session.scalars(select(Category).order_by(Category.sort, Category.id))
        rows = [[button(_mark(c.is_active, c.title), f"g_cat:{c.id}:0")] for c in sections]
    test = await mock_sections(ctx)
    text = "<b>Товары и цены</b>\nВыберите раздел."
    if test and not ctx.settings.allow_mock_sales:
        text += (
            f"\n\nТестовые разделы: {safe(', '.join(test))}. Покупатели видят их с пометкой «Скоро в продаже» и "
            "купить не могут. Вы можете проверить покупку без оплаты."
        )
    return text, rows


async def mock_sections(ctx: AppContext) -> list[str]:
    codes = [slug for slug, provider in ctx.providers.sections.items() if provider == "mock"]
    async with ctx.sessions() as session:
        titles = await session.scalars(select(Category.title).where(Category.slug.in_(codes)).order_by(Category.sort))
        return list(titles)


async def section_card(ctx: AppContext, category_id: int, page: int) -> Card:
    async with ctx.sessions() as session:
        section = await _get(session, Category, category_id)
        products = list(
            await session.scalars(
                select(Product).where(Product.category_id == category_id).order_by(Product.sort, Product.id)
            )
        )
    shown = products[page * PAGE : (page + 1) * PAGE]
    rows = pack([button(clip(_mark(p.is_active, p.title), 40), f"g_item:{p.id}") for p in shown])
    rows += pages(f"g_cat:{category_id}", page, len(products), PAGE)
    rows.append([button("Добавить свой товар", f"form:category:{category_id}:product", style="primary")])
    rows.append([button("Скрыть раздел" if section.is_active else "Показать раздел", f"g_cat_hide:{category_id}")])
    rows.append([button("‹ Разделы", "g_all")])
    state = "" if section.is_active else "\nРаздел скрыт от покупателей."
    return f"<b>{safe(section.title)}</b>\nТоваров: {len(products)}{state}", rows


async def product_card(ctx: AppContext, product_id: int) -> Card:
    async with ctx.sessions() as session:
        item = await session.scalar(
            select(Product).where(Product.id == product_id).options(selectinload(Product.variants))
        )
        if item is None:
            raise NotFoundError("Товар не найден")
        prices = await ctx.catalog.price_all(session, [item])
        markup = item.markup_percent
        shared = await get_markup(session, ctx.settings)
        stock = await goods.stock_levels(session, [v.id for v in item.variants])
    currency = ctx.settings.base_currency
    rows: list[Row] = []
    for v in item.variants:
        if not v.is_available:
            continue
        left = f", осталось {stock.get(v.id, 0)}" if goods.sells_keys(v) else ""
        label = f"{v.title}: {money(prices[v.id], currency)}{left}"
        rows.append([button(clip(_mark(v.is_active, label), 46), f"g_var:{v.id}")])
    rows.append([button("Добавить вариант", f"form:product:{item.id}:variant")])
    rows.append(
        [button("Название", f"form:product:{item.id}:title"), button("Описание", f"form:product:{item.id}:description")]
    )
    rows.append(
        [
            button("Наценка", f"form:product:{item.id}:markup"),
            button("Скрыть" if item.is_active else "Показать", f"g_item_hide:{item.id}"),
        ]
    )
    rows.append([button("‹ Назад", f"g_cat:{item.category_id}:0")])
    text = f"<b>{safe(item.title)}</b>\n{safe(item.description, 600)}\n\nНаценка: "
    text += percent(markup) if markup is not None else f"{percent(shared)}, общая"
    if not item.is_active:
        text += "\nТовар скрыт от покупателей."
    return text, rows


async def variant_card(ctx: AppContext, variant_id: int) -> Card:
    async with ctx.sessions() as session:
        v = await session.scalar(
            select(ProductVariant).where(ProductVariant.id == variant_id).options(selectinload(ProductVariant.product))
        )
        if v is None:
            raise NotFoundError("Вариант не найден")
        price = await ctx.catalog.price(session, v, v.product)
        left = (await goods.stock_levels(session, [v.id])).get(v.id, 0)
    currency = ctx.settings.base_currency
    lines = [
        f"<b>{safe(v.product.title)}, {safe(v.title)}</b>",
        "",
        f"Себестоимость: {money(v.cost, currency)}",
        f"Покупатель платит: {money(price, currency)}",
        f"Выдача: {'сразу' if v.fulfillment_type is FulfillmentType.AUTO else 'вручную, через вас'}",
    ]
    rows: list[Row] = []
    if goods.sells_keys(v):
        lines.append(f"Кодов в наличии: {left}")
        rows.append([button("Загрузить коды", f"form:variant:{v.id}:keys", style="primary")])
    if v.provider == "stock":
        row = [button("Название", f"form:variant:{v.id}:title"), button("Себестоимость", f"form:variant:{v.id}:cost")]
        rows.append(row)
    else:
        lines.append(f"Поставщик: {safe(v.provider)}. Название и себестоимость приходят от него.")
    if not v.is_active:
        lines.append("Вариант скрыт от покупателей.")
    rows.append([button("Скрыть" if v.is_active else "Показать", f"g_var_hide:{v.id}")])
    rows.append([button("‹ Назад", f"g_item:{v.product_id}")])
    return "\n".join(lines), rows


def _mark(active: bool, text: str) -> str:
    return text if active else f"🚫 {text}"


async def _get[T: (Category, Product, ProductVariant)](session: AsyncSession, model: type[T], object_id: int) -> T:
    instance = await session.get(model, object_id)
    if instance is None:
        raise NotFoundError("Не найдено")
    return instance


async def _toggle(ctx: AppContext, model: Any, object_id: int) -> None:
    async with ctx.sessions() as session:
        instance = await _get(session, model, object_id)
        instance.is_active = not instance.is_active
        await session.commit()


# --- questions of the forms ---

QUESTIONS = {
    ("shop", "markup"): "Какую наценку сделать на все товары, в процентах? Например: <code>25</code>",
    ("product", "markup"): (
        "Какую наценку сделать на этот товар, в процентах? Например: <code>25</code>\n"
        "Отправьте <code>-</code>, чтобы вернуть общую."
    ),
    ("category", "product"): "Как назвать товар? Например: <code>Xbox Game Pass</code>",
    ("product", "title"): "Новое название товара?",
    ("product", "description"): "Новое описание товара? Одно-два предложения.",
    ("product", "variant"): "Как назвать вариант? Например: <code>1 месяц</code> или <code>$10</code>",
    ("variant", "title"): "Новое название варианта?",
    ("variant", "cost"): "Сколько вы сами платите за штуку? Например: <code>8,50</code>",
    ("variant", "keys"): (
        "Отправьте коды, каждый с новой строки. Каждый код получит один покупатель. "
        "Повторы бот пропустит. Можно текстом или файлом .txt."
    ),
}


def _number(text: str) -> Decimal:
    try:
        value = Decimal(text.strip().rstrip("%").lstrip("$").replace(",", ".").replace(" ", ""))
    except InvalidOperation:
        value = Decimal("NaN")
    if not value.is_finite():
        raise DomainError("Нужно число, например 25 или 8,50.")
    return value


async def _lines(message: Message, ctx: AppContext) -> list[str]:
    text = message.text or ""
    if message.document is not None:
        if (message.document.file_size or 0) > 1_000_000:
            raise DomainError("Файл слишком большой. Разбейте его на части до 1 МБ.")
        file = await ctx.bot.download(message.document)
        try:
            text = file.read().decode("utf-8-sig") if file else ""
        except UnicodeDecodeError as exc:
            raise DomainError("Не получилось прочитать файл. Сохраните его как обычный текст .txt в UTF-8.") from exc
    keys = [line.strip() for line in text.splitlines() if line.strip()]
    if not keys:
        raise DomainError("Не вижу кодов. Отправьте их текстом, каждый с новой строки.")
    if len(keys) > 1000 or any(len(key) > 2000 for key in keys):
        raise DomainError("За один раз можно загрузить до 1000 кодов, каждый до 2000 знаков.")
    return keys


async def save(ctx: AppContext, message: Message, state: FSMContext) -> Card | str:
    """Apply one answer. Returns the card to show, or the next question of a longer form."""
    data = await state.get_data()
    target, object_id, name = str(data["target"]), int(data["id"]), str(data["name"])
    text = (message.text or "").strip()
    if name != "keys" and not text:
        raise DomainError("Отправьте ответ текстом.")
    async with ctx.sessions() as session:
        match target, name:
            case "shop", "markup":
                value = _number(text)
                if not 0 <= value <= 1000:
                    raise DomainError("Процент должен быть от 0 до 1000.")
                await set_markup(session, value)
                return f"Наценка теперь {percent(value)}. Цены в магазине уже пересчитаны.", []
            case "category", "product":
                section = await _get(session, Category, object_id)
                new = ProductCreateIn(
                    category=section.slug, slug=f"own-{uuid.uuid4().hex[:10]}", title=text, color="#3c3c42"
                )
                item = await goods.create_product(session, new)
                return await product_card(ctx, item.id)
            case "product", "variant":
                return await _new_variant(ctx, session, state, object_id, text)
            case "product", _:
                item = await _get(session, Product, object_id)
                if name == "markup":
                    markup = None if text == "-" else _number(text)
                    if markup is not None and not 0 <= markup <= 1000:
                        raise DomainError("Процент должен быть от 0 до 1000.")
                    item.markup_percent = markup
                elif name == "title":
                    item.title = clip(text, 128)
                else:
                    item.description = clip(text, 1000)
                refresh_search_text(item)
                await session.commit()
                return await product_card(ctx, object_id)
        variant = await _get(session, ProductVariant, object_id)
        if name == "keys":
            added, available = await goods.add_keys(session, variant, await _lines(message, ctx))
            card, rows = await variant_card(ctx, object_id)
            return f"Добавлено кодов: {added}. В наличии: {available}.\n\n{card}", rows
        if name == "cost":
            variant.cost = _cost(text)
        else:
            variant.title = clip(text, 128)
        await session.commit()
    return await variant_card(ctx, object_id)


def _cost(text: str) -> Decimal:
    value = _number(text)
    if not 0 < value <= 100_000:
        raise DomainError("Сумма должна быть больше нуля.")
    return value


async def _new_variant(
    ctx: AppContext, session: AsyncSession, state: FSMContext, product_id: int, text: str
) -> Card | str:
    """Title, cost, what to ask the customer. The kind of delivery is chosen with a button."""
    draft: dict[str, Any] = dict((await state.get_data()).get("draft") or {})
    if "title" not in draft:
        await state.update_data(draft={"title": clip(text, 128)})
        return QUESTIONS["variant", "cost"]
    if "cost" not in draft:
        await state.update_data(draft={**draft, "cost": str(_cost(text))})
        rows: list[Row] = [
            [button("Сразу, из моих кодов", "g_kind:auto")],
            [button("Вручную, через меня", "g_kind:manual")],
        ]
        return "Как выдавать товар?", rows
    if draft.get("kind") != "manual":
        raise DomainError("Выберите способ выдачи кнопкой выше.")
    fields = [] if text == "-" else [InputField(key="data", label=clip(text, 60), type="text")]
    return await _finish_variant(ctx, session, product_id, draft, fields)


async def _finish_variant(
    ctx: AppContext, session: AsyncSession, product_id: int, draft: dict[str, Any], fields: list[InputField]
) -> Card:
    new = VariantCreateIn(
        title=draft["title"],
        cost=Decimal(draft["cost"]),
        fulfillment_type=FulfillmentType(draft["kind"]),
        input_fields=fields,
    )
    variant = await goods.create_variant(session, product_id, new)
    return await variant_card(ctx, variant.id)


# --- router ---


def build_manage_router() -> Router:
    router = Router(name="manage")
    cards: dict[str, Callable[..., Awaitable[Card]]] = {
        "g_all": sections_card, "g_cat": section_card, "g_item": product_card, "g_var": variant_card,
    }  # fmt: skip
    toggles: dict[str, tuple[Any, Callable[..., Awaitable[Card]]]] = {
        "g_cat_hide": (Category, lambda ctx, object_id: section_card(ctx, object_id, 0)),
        "g_item_hide": (Product, product_card),
        "g_var_hide": (ProductVariant, variant_card),
    }

    async def redraw(query: CallbackQuery, card: Card) -> None:
        await query.answer()
        if isinstance(query.message, Message):
            await query.message.edit_text(card[0], reply_markup=InlineKeyboardMarkup(inline_keyboard=card[1]))

    @router.callback_query(F.data.split(":")[0].in_({*cards, *toggles}))
    async def open_card(query: CallbackQuery, ctx: AppContext, state: FSMContext) -> None:
        name, *args = (query.data or "").split(":")
        numbers = [int(arg) for arg in args]
        await state.set_state(None)
        try:
            if name in toggles:
                model, card = toggles[name]
                await _toggle(ctx, model, numbers[0])
                await redraw(query, await card(ctx, numbers[0]))
            else:
                await redraw(query, await cards[name](ctx, *numbers))
        except DomainError as exc:
            await query.answer(exc.message, show_alert=True)

    @router.callback_query(F.data.startswith("form:"))
    async def ask(query: CallbackQuery, state: FSMContext) -> None:
        _, target, object_id, name = (query.data or "").split(":")
        await state.set_state(Form.value)
        await state.update_data(target=target, id=int(object_id), name=name, draft=None)
        await query.answer()
        if isinstance(query.message, Message):
            await query.message.answer(QUESTIONS[target, name] + CANCEL_HINT)

    @router.callback_query(F.data.startswith("g_kind:"), StateFilter(Form.value))
    async def choose_kind(query: CallbackQuery, ctx: AppContext, state: FSMContext) -> None:
        data = await state.get_data()
        kind = (query.data or "").split(":")[1]
        draft = {**(data.get("draft") or {}), "kind": kind}
        if "cost" not in draft:
            await query.answer("Эта кнопка устарела.")
            return
        await state.update_data(draft=draft)
        if kind == "auto":
            async with ctx.sessions() as session:
                card = await _finish_variant(ctx, session, int(data["id"]), draft, [])
            await state.set_state(None)
            await redraw(query, card)
            return
        await query.answer()
        if isinstance(query.message, Message):
            await query.message.edit_text(
                "Что спросить у покупателя перед оплатой? Например: <code>Email аккаунта</code>\n"
                "Отправьте <code>-</code>, если ничего не нужно." + CANCEL_HINT
            )

    @router.message(Form.value, is_answer)
    async def answer(message: Message, ctx: AppContext, state: FSMContext) -> None:
        try:
            result = await save(ctx, message, state)
        except DomainError as exc:
            await message.answer(f"{exc.message} Попробуйте ещё раз или отправьте /cancel.")
            return
        except ValidationError:
            await message.answer("Так записать не получится. Попробуйте короче или отправьте /cancel.")
            return
        if isinstance(result, str):
            await message.answer(result + CANCEL_HINT)
            return
        text, rows = result
        if not _is_question(rows):
            await state.set_state(None)
        await message.answer(text, reply_markup=InlineKeyboardMarkup(inline_keyboard=rows) if rows else None)

    return router


def is_answer(message: Message) -> bool:
    """Anything but a command: a photo or a file is an answer too."""
    return not (message.text or "").startswith("/")


def _is_question(rows: list[Row]) -> bool:
    return bool(rows) and (rows[0][0].callback_data or "").startswith("g_kind:")
