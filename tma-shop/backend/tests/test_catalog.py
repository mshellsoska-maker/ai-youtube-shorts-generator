from decimal import Decimal

from app.fulfillment.mock import MockProvider
from app.services.rates import Rates, RatesService
from tests.conftest import ADMIN, Shop


async def test_catalog_search_and_prices(shop: Shop) -> None:
    assert [c["slug"] for c in await shop.ok("GET", "/categories")] == ["esim", "subscriptions", "giftcards", "otp"]
    assert [p["slug"] for p in await shop.ok("GET", "/products", params={"q": "СТАМБУЛ"})] == ["esim-tr"]
    assert await shop.ok("GET", "/products", params={"q": "%"}) == []

    steam = await shop.ok("GET", "/products/steam")
    price = steam["variants"][0]["price"]
    # cost 5.15 + 20% = 6.18 USD; 6.18 / 0.013 = 475.4, rounded up
    assert price["amount"] == "6.18"
    assert price["stars"] == 476
    assert price["rub"] == "494.40"
    assert price["crypto"] == {"USDT": "6.18", "TON": "2.472", "BTC": "0.0000618"}


async def test_admin_changes_markup_and_catalog(shop: Shop) -> None:
    await shop.ok("PUT", "/admin/settings", ADMIN, json={"markup_percent": "50"})
    steam = await shop.ok("GET", "/products/steam")
    assert steam["variants"][0]["price"]["amount"] == "7.73"

    products = await shop.ok("GET", "/admin/products", ADMIN, params={"category": "giftcards"})
    steam_id = next(p["id"] for p in products if p["slug"] == "steam")
    await shop.ok("PATCH", f"/admin/products/{steam_id}", ADMIN, json={"markup_percent": "0"})
    assert (await shop.ok("GET", "/products/steam"))["variants"][0]["price"]["amount"] == "5.15"
    await shop.ok("PATCH", f"/admin/products/{steam_id}", ADMIN, json={"title": "Стим", "markup_percent": None})
    assert (await shop.ok("GET", "/products/steam"))["variants"][0]["price"]["amount"] == "7.73"
    assert [p["title"] for p in await shop.ok("GET", "/products", params={"q": "игры стим"})] == ["Стим"]

    await shop.ok("PATCH", f"/admin/products/{steam_id}", ADMIN, json={"is_active": False})
    assert (await shop.api("GET", "/products/steam")).status_code == 404


async def test_sync_replaces_supplier_and_keeps_admin_choices(shop: Shop) -> None:
    class Airalo(MockProvider):
        code = "airalo"

        async def get_catalog(self, section: str):  # type: ignore[no-untyped-def]
            return (await super().get_catalog("esim"))[:2]

    hidden = await shop.variant("esim:ae:1gb-7d")
    await shop.ok("PATCH", f"/admin/variants/{hidden.id}", ADMIN, json={"is_active": False})
    shop.ctx.providers._providers["airalo"] = Airalo()
    shop.ctx.providers.sections["esim"] = "airalo"
    report = await shop.ctx.catalog.sync_section("esim")
    assert (report.created, report.withdrawn) == (2, 32)
    # Only Turkey is left, sold by the new supplier; other sections are untouched.
    assert [p["slug"] for p in await shop.ok("GET", "/products", params={"category": "esim"})] == ["esim-tr"]
    assert await shop.ok("GET", "/products", params={"category": "otp"})

    shop.ctx.providers.sections["esim"] = "mock"
    report = await shop.ctx.catalog.sync_section("esim")
    assert (report.updated, report.withdrawn) == (32, 2)
    assert (await shop.variant("esim:ae:1gb-7d")) and len(
        (await shop.ok("GET", "/products/esim-ae"))["variants"]
    ) == 3  # still hidden by the admin


async def test_rub_base_currency(shop: Shop) -> None:
    settings = shop.ctx.settings.model_copy(update={"base_currency": "RUB"})
    service = RatesService(settings, shop.ctx.kv, shop.ctx.http)
    rates = Rates(Decimal(80), {"USDT": Decimal(1)}, True)
    quote = service.quote(Decimal(800), rates)
    assert (quote.rub, quote.crypto["USDT"], quote.stars) == (Decimal("800.00"), Decimal("10.00"), 770)
    assert service.from_usd(Decimal(10), rates) == 800
