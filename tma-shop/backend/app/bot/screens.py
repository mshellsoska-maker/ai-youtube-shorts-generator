"""What the customer sees. Pure functions: data in, text and buttons out."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import quote as url_quote

from app.bot.keyboards import Row, button, pack, pages
from app.bot.text import clip, coins, integer, moment, money, percent, plural, safe, stars
from app.models import Category, FulfillmentType, Order, OrderStatus, Payment, Product, ProductVariant, User
from app.payments.base import RefundTarget
from app.services.rates import Quote
from app.services.users import ReferralStats

PAGE = 16
ORDERS_PAGE = 8
# Short enough for half of a phone screen; other sections use their own title.
SECTION_BUTTON = {
    "esim": "🌍 eSIM", "subscriptions": "✨ Подписки", "giftcards": "🎮 Игры и карты", "otp": "💬 SMS-номера",
}  # fmt: skip
STATUS = {
    OrderStatus.PENDING_PAYMENT: "ждёт оплаты",
    OrderStatus.PAID: "выполняется",
    OrderStatus.PROCESSING: "выполняется",
    OrderStatus.COMPLETED: "готов",
    OrderStatus.REFUNDED: "деньги вернулись",
    OrderStatus.CANCELLED: "отменён",
}
INPUT_LABEL = {"login": "Логин", "account": "Аккаунт"}
BACK_HOME = button("‹ В магазин", "home")


@dataclass(frozen=True, slots=True)
class Screen:
    text: str
    rows: list[Row] = field(default_factory=list)
    #: Names of pictures, the best one first. The first that exists is shown.
    pictures: tuple[str, ...] = ("home",)
    #: Set while this screen carries the payment buttons of an order.
    checkout_of: int | None = None


def short_title(title: str) -> str:
    """Inside «eSIM» there is no need to repeat «eSIM» on every button."""
    return title.removeprefix("eSIM ").removesuffix(", SMS-код")


def goods_name(order: Order) -> str:
    return f"{order.product_title}, {order.variant_title}"


def tag(quote: Quote, in_stars: bool) -> str:
    return stars(quote.stars) if in_stars else money(quote.amount, quote.currency)


# --- shop window ---


def home(user: User, currency: str, categories: Sequence[Category], live: Sequence[Order], is_admin: bool) -> Screen:
    rows: list[Row] = [
        [button(clip(f"{goods_name(order)}: {STATUS[order.status]}", 46), f"order:{order.id}", style="primary")]
        for order in live
    ]
    rows += pack([button(SECTION_BUTTON.get(c.slug, clip(c.title, 40)), f"cat:{c.id}:0") for c in categories])
    rows.append([button("Мои заказы", "orders:0"), button("Баланс", "me")])
    if is_admin:
        rows.append([button("Управление магазином", "admin")])
    text = (
        f"<b>{safe(user.first_name, 40)}, ваш баланс {money(user.balance, currency)}</b>\n\n"
        "Выберите раздел или просто напишите, что ищете. Например: <i>Турция</i> или <i>Steam</i>."
    )
    return Screen(text, rows)


def category(section: Category, products: Sequence[Product], page: int) -> Screen:
    shown = products[page * PAGE : (page + 1) * PAGE]
    rows = pack([_product_button(product, section.slug) for product in shown])
    rows += pages(f"cat:{section.id}", page, len(products), PAGE)
    rows.append([BACK_HOME])
    text = f"<b>{safe(section.title)}</b>\n{safe(section.subtitle)}" if products else "Здесь пока ничего нет."
    return Screen(text, rows, (section.slug, "home"))


def _product_button(product: Product, section: str | None = None) -> Any:
    title = short_title(product.title) if section else product.title
    return button(clip(f"{product.icon} {title}".strip(), 40), f"item:{product.id}")


def search(query: str, products: Sequence[Product]) -> Screen:
    if not products:
        text = (
            f"По запросу «{safe(query, 60)}» ничего не нашлось.\n\n"
            "Попробуйте название страны, сервиса или игры или выберите раздел."
        )
        return Screen(text, [[BACK_HOME]])
    rows = pack([_product_button(product) for product in products[:PAGE]])
    return Screen(f"Вот что есть по запросу «{safe(query, 60)}»:", [*rows, [BACK_HOME]])


def product(
    item: Product,
    variants: Sequence[ProductVariant],
    quotes: dict[int, Quote],
    sold_out: set[int],
    in_stars: bool,
    for_sale: bool,
    is_test: bool,
) -> Screen:
    lines = [f"<b>{safe(item.title)}</b>"]
    if item.description:
        lines.append(safe(item.description, 500))
    details = {v.subtitle for v in variants}
    # «7 дней» fits on the button; «На ваш аккаунт, 5–60 минут» does not and goes to the text.
    on_button = len(details) > 1 and max(map(len, details)) <= 12
    if details != {""} and not on_button:
        lines.append("")
        lines += (
            [f"<b>{safe(v.title)}</b>: {safe(_lower(v.subtitle))}" for v in variants if v.subtitle]
            if len(details) > 1
            else [safe(details.pop())]
        )
    buttons = []
    for v in variants:
        title = f"{v.title}, {v.subtitle}" if on_button and v.subtitle else v.title
        gone = v.id in sold_out
        label = f"{title}: закончился" if gone else f"{title} за {tag(quotes[v.id], in_stars)}"
        buttons.append(button(label, "gone" if gone else f"buy:{v.id}"))
    if not variants:
        lines += ["", "Сейчас этого товара нет."]
    elif not for_sale:
        lines += ["", "Скоро в продаже."]
        buttons = []
    elif is_test:
        lines += ["", "<i>Тестовый товар: код будет ненастоящим. Купить его можете только вы, администратор.</i>"]
    rows = [*pack(buttons, 17), [button("‹ Назад", f"cat:{item.category_id}:0")]]
    return Screen("\n".join(lines), rows, (item.slug, item.category.slug, "home"))


def _lower(text: str) -> str:
    return text[:1].lower() + text[1:]


def ask_input(item: Product, variant: ProductVariant, spec: dict[str, Any], error: str | None = None) -> Screen:
    lines = [f"<b>{safe(item.title)}, {safe(variant.title)}</b>", ""]
    if error:
        lines += [f"⚠️ {safe(error)}", ""]
    lines.append(f"Напишите сюда: <b>{safe(_lower(spec['label']))}</b>")
    if spec.get("placeholder"):
        lines.append(f"Например: <code>{safe(spec['placeholder'])}</code>")
    if spec.get("hint"):
        lines += ["", safe(spec["hint"])]
    return Screen("\n".join(lines), [[button("‹ Назад", f"item:{item.id}")]], (item.slug, item.category.slug, "home"))


# --- checkout ---


@dataclass(frozen=True, slots=True)
class Ways:
    """How this customer may pay for one thing."""

    stars: bool
    assets: tuple[str, ...]
    balance: bool
    dry_run: bool


def _payment_rows(target: str, quote: Quote, ways: Ways) -> tuple[list[str], list[Row]]:
    lines: list[str] = []
    rows: list[Row] = []
    if ways.stars:
        rows.append([button(f"Stars: {stars(quote.stars)}", f"{target}:stars", style="success")])
    if ways.assets:
        amounts = [coins(quote.crypto[a], a) for a in ways.assets if a in quote.crypto]
        lines.append(f"Криптовалютой: {', '.join(amounts)}" if amounts else "Криптовалютой")
        rows.append([button(asset, f"{target}:crypto:{asset}") for asset in ways.assets])
    if ways.balance:
        rows.append([button(f"С баланса: {money(quote.amount, quote.currency)}", f"{target}:balance")])
    if ways.dry_run:
        rows.append([button("Проверить без оплаты", f"{target}:test")])
    return lines, rows


def checkout(
    item: Product, variant: ProductVariant, inputs: dict[str, str], quote: Quote, ways: Ways, user: User
) -> Screen:
    lines = [f"<b>{safe(item.title)}, {safe(variant.title)}</b>"]
    if variant.subtitle:
        lines.append(safe(variant.subtitle))
    lines += [f"{INPUT_LABEL.get(key, 'Данные')}: <code>{safe(value)}</code>" for key, value in inputs.items()]
    more, rows = _payment_rows(f"new:{variant.id}", quote, ways)
    lines += ["", f"К оплате <b>{money(quote.amount, quote.currency)}</b> или {stars(quote.stars)}", *more]
    if 0 < user.balance < quote.amount:
        lines.append(f"На балансе {money(user.balance, quote.currency)}, для этого заказа не хватает")
    lines += ["", "Чем оплатить?"]
    rows.append([button("‹ Назад", f"item:{item.id}")])
    return Screen("\n".join(lines), rows, (item.slug, item.category.slug, "home"))


def _order_head(order: Order) -> list[str]:
    lines = [f"<b>{safe(goods_name(order))}</b>", f"Заказ №{order.id}"]
    lines += [f"{INPUT_LABEL.get(k, 'Данные')}: <code>{safe(v)}</code>" for k, v in order.input_data.items()]
    return lines


def _order_pictures(order: Order) -> tuple[str, ...]:
    return (order.product_slug, order.category, "home")


def choose_payment(order: Order, quote: Quote, ways: Ways) -> Screen:
    more, rows = _payment_rows(f"pay:{order.id}", quote, ways)
    lines = [*_order_head(order), "", f"К оплате <b>{money(quote.amount, quote.currency)}</b>", *more]
    lines += ["", "Чем оплатить?"]
    rows.append([button("Отменить заказ", f"cancel:{order.id}")])
    rows.append([BACK_HOME])
    return Screen("\n".join(lines), rows, _order_pictures(order), order.id)


def invoice(order: Order, payment: Payment, minutes: int) -> Screen:
    if payment.gateway == "stars":
        amount = stars(int(payment.asset_amount or 0))
        hint = "Нажмите кнопку, Telegram откроет окно оплаты."
    else:
        amount = coins(payment.asset_amount, payment.asset) if payment.asset_amount else payment.asset
        hint = "Счёт откроется в @CryptoBot. После оплаты товар придёт сюда сам, обычно в течение минуты."
    rows = [[button(f"Оплатить {amount}", url=payment.pay_url, style="success")]]
    if payment.gateway == "crypto":
        rows.append([button("Я оплатил", f"check:{order.id}")])
    rows.append([button("Другой способ", f"ways:{order.id}"), button("Отменить", f"cancel:{order.id}")])
    lines = [*_order_head(order), "", f"К оплате <b>{amount}</b>", hint]
    lines.append(f"Цена закреплена на {plural(minutes, 'минуту', 'минуты', 'минут')}.")
    return Screen("\n".join(lines), rows, _order_pictures(order), order.id)


# --- orders ---


def orders(items: Sequence[Order], page: int, total: int) -> Screen:
    rows: list[Row] = [
        [button(clip(f"{o.icon} {goods_name(o)}: {STATUS[o.status]}".strip(), 46), f"order:{o.id}")] for o in items
    ]
    rows += pages("orders", page, total, ORDERS_PAGE)
    rows.append([BACK_HOME])
    text = "<b>Мои заказы</b>" if items else "<b>Заказов ещё нет</b>\nКогда вы что-нибудь купите, заказ появится здесь."
    return Screen(text, rows)


def order(
    item: Order, refunded_to: RefundTarget | None = None, timezone: str = "UTC", just_paid: bool = False
) -> Screen:
    """The state of an order that no longer waits for a payment."""
    head = _order_head(item)
    rows: list[Row] = []
    if item.status in (OrderStatus.PAID, OrderStatus.PROCESSING):
        if item.fulfillment_type is FulfillmentType.MANUAL or item.needs_admin:
            state = "Оплата получена. Оператор выполнит заказ, обычно это 5–60 минут. Результат придёт сюда."
        elif item.category == "otp" and item.delivery:
            state = "Ждём SMS. Код придёт сюда сам."
            rows.append([button("Показать номер", f"goods:{item.id}")])
        else:
            state = "Оплата получена. Товар придёт сюда через несколько секунд."
    elif item.status is OrderStatus.COMPLETED:
        state = "Готово. Товар пришёл следующим сообщением." if just_paid else "Готово."
        if not just_paid:
            rows.append([button("Показать товар", f"goods:{item.id}", style="primary")])
            rows.append([button("Купить ещё", f"again:{item.id}")])
    elif item.status is OrderStatus.REFUNDED:
        where = (
            "Stars вернулись на ваш счёт в Telegram."
            if refunded_to is RefundTarget.ORIGINAL
            else ("Деньги вернулись на баланс. Ими можно оплатить любой заказ.")
        )
        state = where if refunded_to else "Деньги вернулись."
        rows.append([button("Заказать снова", f"again:{item.id}")])
    else:
        state = (
            "Заказ отменён, деньги не списаны. Если вы всё-таки успели заплатить, мы выполним его, как только "
            "придёт платёж."
        )
        rows.append([button("Заказать снова", f"again:{item.id}")])
    if not just_paid:
        head.append(f"{money(item.amount, item.currency)}, {moment(item.created_at, timezone)}")
        rows.append([button("‹ Мои заказы", "orders:0"), button("В магазин", "home")])
    return Screen("\n".join([*head, "", state]), rows, _order_pictures(item))


def goods(item: Order, delivery: dict[str, Any], ready: bool = True) -> tuple[str, list[Row]]:
    """The purchase itself: a separate message that nothing ever overwrites."""
    lines = [f"{'✅' if ready else '⏳'} <b>{safe(goods_name(item))}</b>", f"Заказ №{item.id}", ""]
    rows: list[Row] = []
    if qr := delivery.get("qr"):
        link = f"https://esimsetup.apple.com/esim_qrcode_provisioning?carddata={url_quote(qr, safe='')}"
        rows.append([button("Установить на iPhone", url=link, style="success")])
    for entry in delivery.get("fields", []):
        label, value = entry["label"], entry["value"]
        lines.append(f"{safe(label)}: <code>{safe(value, 2500)}</code>")
        if len(value) <= 256:
            rows.append([button(clip(f"Скопировать {_lower(label)}", 40), copy=value)])
    if not ready:
        lines += ["", "Введите этот номер там, где нужен код, и запросите SMS. Код придёт сюда сам."]
    if delivery.get("note"):
        lines += ["", safe(delivery["note"], 3200)]
    if ready:
        rows.append([button("Купить ещё", f"+again:{item.id}"), button("В магазин", "+home")])
    return "\n".join(lines), rows


# --- profile ---


def profile(user: User, currency: str, stats: ReferralStats, referral_percent: Any, link: str) -> Screen:
    lines = [
        f"<b>Баланс {money(user.balance, currency)}</b>",
        "Им можно оплатить любой заказ. Сюда приходят бонусы и возвраты.",
    ]
    rows: list[Row] = []
    if referral_percent > 0:
        lines += [
            "",
            f"<b>{percent(referral_percent)} с покупок друзей</b>",
            "Отправьте другу ссылку. С каждой его оплаты в Stars или криптовалюте вам придёт бонус.",
            "",
            f"Приглашено: {integer(stats.invited)}",
            f"Заработано: {money(stats.earned, currency)}",
            "",
            f"<code>{safe(link)}</code>",
        ]
        message = "eSIM для поездок, подписки и пополнение Steam прямо в Telegram"
        share = f"https://t.me/share/url?url={url_quote(link, safe='')}&text={url_quote(message)}"
        rows.append([button("Отправить другу", url=share, style="primary")])
    rows.append([button("Мои заказы", "orders:0"), button("Помощь", "help")])
    rows.append([BACK_HOME])
    return Screen("\n".join(lines), rows)


def support(contact: str, can_write: bool) -> Screen:
    lines = ["<b>Помощь с заказами и оплатой</b>", ""]
    rows: list[Row] = []
    if contact:
        lines.append(f"Напишите нам: {safe(contact)}")
        if contact.startswith("@"):
            rows.append([button("Написать в поддержку", url=f"https://t.me/{contact[1:]}", style="primary")])
    elif can_write:
        lines.append("Нажмите кнопку и опишите вопрос. Ответ придёт в этот чат.")
        rows.append([button("Задать вопрос", "ask", style="primary")])
    lines += [
        "",
        "Укажите номер заказа, он есть в разделе «Мои заказы». Если услугу не удалось оказать, вернём деньги: "
        "Stars вернутся в Telegram, остальное на баланс.",
    ]
    rows.append([BACK_HOME])
    return Screen("\n".join(lines), rows)
