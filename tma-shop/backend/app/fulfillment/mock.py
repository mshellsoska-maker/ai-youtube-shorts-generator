from __future__ import annotations

import hashlib
import time
from decimal import Decimal
from typing import Any

from app.fulfillment.base import (
    CatalogItem,
    Delivery,
    FulfillmentProvider,
    ProviderOrderRequest,
    ProviderResult,
    ProviderState,
)  # fmt: skip
from app.models import FulfillmentType

SMS_DELAY_SECONDS = 8

_ESIM_REGIONS = [
    ("tr", "Турция", "🇹🇷", 1.0, "turkey стамбул анталья"),
    ("ae", "ОАЭ", "🇦🇪", 1.7, "uae dubai дубай эмираты"),
    ("th", "Таиланд", "🇹🇭", 1.1, "thailand пхукет бангкок"),
    ("eu", "Европа, 33 страны", "🇪🇺", 1.2, "europe германия франция испания италия"),
    ("us", "США", "🇺🇸", 1.4, "usa america америка"),
    ("jp", "Япония", "🇯🇵", 1.5, "japan токио"),
    ("ge", "Грузия", "🇬🇪", 1.3, "georgia тбилиси батуми"),
    ("world", "Весь мир, 120 стран", "🌍", 2.6, "global world"),
]
_ESIM_PACKAGES = [(1, 7, "2.10"), (3, 30, "4.60"), (10, 30, "11.50"), (20, 30, "19.00")]


def _months(plan: str) -> int:
    """«Basic, 1 месяц» -> 1. The Mini App shows the price per month for longer plans."""
    return next(int(word) for word in plan.split() if word.isdecimal())


def _account_field(service: str) -> dict[str, Any]:
    return {
        "key": "account", "label": f"Email аккаунта {service}", "placeholder": "name@example.com",
        "hint": "Пароль не нужен. Если понадобится подтверждение, оператор напишет вам в чат.",
        "type": "email", "required": True, "pattern": r"[^@\s]+@[^@\s]+\.[^@\s]+",
    }  # fmt: skip


_STEAM_LOGIN = {
    "key": "login", "label": "Логин Steam", "placeholder": "steam_login",
    "hint": "Именно логин для входа, а не никнейм в профиле.",
    "type": "text", "required": True, "pattern": r"[A-Za-z0-9_]{3,64}",
}  # fmt: skip

_SUBSCRIPTIONS: list[tuple[str, str, str, str, list[tuple[str, str, str]], bool]] = [
    # slug, title, color, keywords, (sku, title, cost), ready-made account on sale
    ("chatgpt", "ChatGPT Plus", "#10a37f", "openai gpt чатгпт", [("1m", "1 месяц", "20.00")], True),
    ("claude", "Claude Pro", "#c96442", "anthropic клод", [("1m", "1 месяц", "20.00")], False),
    ("spotify", "Spotify Premium", "#1aa34a", "музыка спотифай",
     [("1m", "1 месяц", "5.50"), ("6m", "6 месяцев", "29.00"), ("12m", "12 месяцев", "54.00")], True),
    ("youtube", "YouTube Premium", "#e02f2f", "ютуб music",
     [("1m", "1 месяц", "4.50"), ("12m", "12 месяцев", "42.00")], False),
    ("midjourney", "Midjourney", "#3b4a6b", "миджорни нейросеть",
     [("basic", "Basic, 1 месяц", "10.00"), ("std", "Standard, 1 месяц", "30.00")], False),
    ("adobe", "Adobe Creative Cloud", "#d6392b", "photoshop фотошоп illustrator",
     [("1m", "1 месяц", "35.00"), ("12m", "12 месяцев", "330.00")], False),
]  # fmt: skip

_GIFTCARDS: list[tuple[str, str, str, str, str, list[int], str]] = [
    # slug, title, color, keywords, region, nominals, cost ratio
    ("apple", "Apple Gift Card", "#5f6b7a", "app store itunes эпл", "США", [5, 10, 25, 50, 100], "0.96"),
    ("google-play", "Google Play", "#2f7de1", "гугл плей android", "США", [5, 10, 25, 50], "0.96"),
    ("roblox", "Roblox", "#4a5568", "робукс robux", "Весь мир", [10, 25, 50], "0.95"),
    ("playstation", "PlayStation Store", "#1f4fbf", "psn sony плейстейшен", "США", [10, 25, 50, 100], "0.96"),
]

_OTP_SERVICES = [
    ("telegram", "Telegram", "#2a9fd8", "телеграм", "0.90"),
    ("whatsapp", "WhatsApp", "#1fa855", "ватсап вацап", "0.70"),
    ("google", "Google", "#d2603a", "gmail youtube гугл", "0.30"),
    ("openai", "OpenAI", "#10a37f", "chatgpt", "0.25"),
    ("instagram", "Instagram", "#c13584", "инстаграм", "0.20"),
    ("discord", "Discord", "#5865f2", "дискорд", "0.20"),
]
_OTP_COUNTRIES = [
    ("gb", "Великобритания", "🇬🇧", "+44 7", "1.0"),
    ("us", "США", "🇺🇸", "+1 20", "1.3"),
    ("id", "Индонезия", "🇮🇩", "+62 81", "0.6"),
    ("kz", "Казахстан", "🇰🇿", "+7 70", "1.4"),
    ("de", "Германия", "🇩🇪", "+49 15", "1.8"),
]


class MockProvider(FulfillmentProvider):
    """Simulates every supplier without network access.

    It keeps no state: everything needed later is encoded in `provider_order_id`, so orders in
    progress survive a restart. All issued codes contain MOCK and are not redeemable.
    """

    code = "mock"

    def __init__(self, manual_autocomplete_seconds: int = 0) -> None:
        self._manual_delay = manual_autocomplete_seconds

    async def get_catalog(self, section: str) -> list[CatalogItem]:
        builders = {
            "esim": self._esim, "subscriptions": self._subscriptions, "giftcards": self._giftcards, "otp": self._otp,
        }  # fmt: skip
        return builders[section]() if section in builders else []

    async def create_order(self, request: ProviderOrderRequest) -> ProviderResult:
        reference = f"{request.order_id}-{int(time.time())}"
        if request.fulfillment_type is FulfillmentType.MANUAL:
            return ProviderResult(ProviderState.PENDING, f"manual-{reference}")
        kind, _, rest = request.sku.partition(":")
        if kind == "otp":
            order_id = f"otp-{rest.split(':')[1]}-{reference}"
            return ProviderResult(ProviderState.PENDING, order_id, Delivery(fields=[("Номер", self._phone(order_id))]))
        if kind == "esim":
            return ProviderResult(ProviderState.COMPLETED, f"esim-{reference}", self._esim_delivery(reference))
        if rest.startswith("steam"):
            note = f"Кошелёк {request.input_data.get('login', '')} пополнен. Баланс обновится в течение минуты."
            return ProviderResult(ProviderState.COMPLETED, f"steam-{reference}", Delivery(note=note))
        if kind == "sub":
            token = self._token(reference, 10)
            fields = [("Логин", f"mock-{token.lower()}@example.com"), ("Пароль", f"MOCK-{token}")]
            note = "Смените пароль сразу после первого входа."
            return ProviderResult(ProviderState.COMPLETED, f"acc-{reference}", Delivery(fields, note=note))
        token = self._token(reference, 12)
        gift_code = f"MOCK-{token[:4]}-{token[4:8]}-{token[8:]}"
        return ProviderResult(ProviderState.COMPLETED, f"gift-{reference}", Delivery([("Код активации", gift_code)]))

    async def check_order_status(self, provider_order_id: str) -> ProviderResult:
        kind = provider_order_id.split("-", 1)[0]
        elapsed = time.time() - int(provider_order_id.rsplit("-", 1)[1])
        if kind == "otp":
            phone = ("Номер", self._phone(provider_order_id))
            if elapsed < SMS_DELAY_SECONDS:
                return ProviderResult(ProviderState.PENDING, provider_order_id, Delivery([phone]))
            code = f"{int(hashlib.sha256(provider_order_id.encode()).hexdigest(), 16) % 1_000_000:06d}"
            fields = [phone, ("Код из SMS", code)]
            note = f"Текст сообщения: «Your verification code is {code}»"
            return ProviderResult(ProviderState.COMPLETED, provider_order_id, Delivery(fields, note=note))
        if kind == "manual" and (self._manual_delay <= 0 or elapsed < self._manual_delay):
            return ProviderResult(ProviderState.PENDING, provider_order_id)
        return ProviderResult(
            ProviderState.COMPLETED,
            provider_order_id,
            Delivery(note="Подписка активирована на вашем аккаунте."),
        )

    # --- generators ---

    @staticmethod
    def _token(seed: str, length: int) -> str:
        return hashlib.sha256(f"mock:{seed}".encode()).hexdigest().upper()[:length]

    @classmethod
    def _esim_delivery(cls, reference: str) -> Delivery:
        code = f"MOCK-{cls._token(reference, 16)}"
        return Delivery(
            fields=[("Адрес SM-DP+", "rsp.mock-esim.example"), ("Код активации", code)],
            qr=f"LPA:1$rsp.mock-esim.example${code}",
            note="Настройки → Сотовая связь → Добавить eSIM. Устанавливайте при стабильном Wi-Fi, "
            "пакет включится при первом подключении к сети в поездке.",
        )

    @staticmethod
    def _phone(provider_order_id: str) -> str:
        country = provider_order_id.split("-")[1]
        prefix = next(c[3] for c in _OTP_COUNTRIES if c[0] == country)
        digits = int(hashlib.md5(provider_order_id.encode(), usedforsecurity=False).hexdigest(), 16) % 10**8
        return f"{prefix}{digits:08d}"

    # --- catalog ---

    @staticmethod
    def _esim() -> list[CatalogItem]:
        return [
            CatalogItem(
                product_slug=f"esim-{slug}", product_title=f"eSIM {title}", icon=flag,
                keywords=f"esim есим интернет {keywords}",
                description="Мобильный интернет без роуминга и смены SIM-карты. QR-код придёт сразу после оплаты.",
                sku=f"esim:{slug}:{gb}gb-{days}d", title=f"{gb} ГБ", subtitle=f"{days} дней",
                cost_usd=(Decimal(cost) * Decimal(str(factor))).quantize(Decimal("0.01")),
                attributes={"gb": gb, "days": days},
            )
            for slug, title, flag, factor, keywords in _ESIM_REGIONS
            for gb, days, cost in _ESIM_PACKAGES
        ]  # fmt: skip

    @staticmethod
    def _subscriptions() -> list[CatalogItem]:
        items: list[CatalogItem] = []
        for slug, title, color, keywords, plans, has_account in _SUBSCRIPTIONS:
            common: dict[str, Any] = {
                "product_slug": slug, "product_title": title, "color": color, "keywords": f"подписка {keywords}",
                "description": "Оплатим подписку на вашем аккаунте или выдадим готовый, если такой вариант есть.",
            }  # fmt: skip
            for sku, plan, cost in plans:
                items.append(CatalogItem(
                    **common, sku=f"sub:{slug}:{sku}", title=plan, subtitle="На ваш аккаунт, 5–60 минут",
                    cost_usd=Decimal(cost), fulfillment_type=FulfillmentType.MANUAL,
                    attributes={"months": _months(plan)},
                    input_fields=[_account_field(title)],
                ))  # fmt: skip
            if has_account:
                sku, plan, cost = plans[0]
                items.append(CatalogItem(
                    **common, sku=f"sub:{slug}:{sku}:account", title=f"{plan}, готовый аккаунт",
                    subtitle="Логин и пароль сразу", cost_usd=Decimal(cost) * Decimal("0.6"),
                ))  # fmt: skip
        return items

    @staticmethod
    def _giftcards() -> list[CatalogItem]:
        items = [
            CatalogItem(
                product_slug="steam", product_title="Steam", color="#1b2f4b", keywords="стим игры пополнение кошелёк",
                description="Пополнение кошелька по логину. Аккаунты РФ, Казахстана и СНГ.",
                sku=f"gift:steam:{usd}", title=f"${usd}", subtitle="На кошелёк Steam",
                cost_usd=Decimal(usd) * Decimal("1.03"), input_fields=[_STEAM_LOGIN],
            )
            for usd in (5, 10, 20, 50, 100)
        ]  # fmt: skip
        for slug, title, color, keywords, region, nominals, ratio in _GIFTCARDS:
            items += [
                CatalogItem(
                    product_slug=slug, product_title=title, color=color, keywords=f"подарочная карта gift {keywords}",
                    description=f"Код пополнения, регион: {region}. Придёт сразу после оплаты.",
                    sku=f"gift:{slug}:{usd}", title=f"${usd}", subtitle=region, cost_usd=Decimal(usd) * Decimal(ratio),
                )
                for usd in nominals
            ]  # fmt: skip
        return items

    @staticmethod
    def _otp() -> list[CatalogItem]:
        return [
            CatalogItem(
                product_slug=f"otp-{slug}", product_title=f"{title}, SMS-код", color=color,
                keywords=f"смс sms номер otp {keywords}",
                description="Временный номер для одного SMS. Если код не придёт, деньги вернутся на баланс.",
                sku=f"otp:{slug}:{country}", title=f"{flag} {name}", subtitle="Одно SMS",
                cost_usd=(Decimal(cost) * Decimal(factor)).quantize(Decimal("0.01")),
                attributes={"country": country},
            )
            for slug, title, color, keywords, cost in _OTP_SERVICES
            for country, name, flag, _, factor in _OTP_COUNTRIES
        ]  # fmt: skip
