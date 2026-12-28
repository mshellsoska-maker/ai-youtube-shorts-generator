import time

import pytest

from app.security import InitDataError, build_init_data, validate_init_data
from tests.conftest import ALICE, BOT_TOKEN, Shop


def test_accepts_valid_data() -> None:
    data = validate_init_data(build_init_data(BOT_TOKEN, 7, "Аня", "anya", "ref_x"), BOT_TOKEN, 60)
    assert (data.user.id, data.user.first_name, data.user.username, data.start_param) == (7, "Аня", "anya", "ref_x")


@pytest.mark.parametrize(
    "raw",
    [
        "",
        "garbage",
        "hash=abc",
        "user=%7B%22id%22%3A1%7D&auth_date=1",
        build_init_data("43:OTHER", 7),
        build_init_data(BOT_TOKEN, 7).replace("%22id%22%3A7", "%22id%22%3A8"),
        build_init_data(BOT_TOKEN, 7) + "&hash=%D1%8F",
        build_init_data(BOT_TOKEN, 7) + "&user=1",
    ],
)
def test_rejects_forged_data(raw: str) -> None:
    with pytest.raises(InitDataError):
        validate_init_data(raw, BOT_TOKEN, 60)


def test_rejects_expired_data() -> None:
    with pytest.raises(InitDataError, match="expired"):
        validate_init_data(build_init_data(BOT_TOKEN, 7), BOT_TOKEN, 60, now=time.time() + 61)


async def test_every_api_route_requires_auth(shop: Shop) -> None:
    schema = shop.client._transport.app.openapi()  # type: ignore[attr-defined]
    checked = 0
    for path, methods in schema["paths"].items():
        if path.startswith("/api"):
            for method in methods:
                url = path.replace("{slug}", "steam").replace("{order_id}", "1")
                url = url.replace("{product_id}", "1").replace("{variant_id}", "1")
                response = await shop.client.request(method, url, json={})
                assert response.status_code == 401, (method, path)
                checked += 1
                if path.startswith("/api/admin"):
                    assert (await shop.api(method, url.removeprefix("/api"), ALICE, json={})).status_code == 403
    assert checked > 20


async def test_webhooks_reject_wrong_secrets(shop: Shop) -> None:
    assert (await shop.client.post("/webhooks/telegram", json={"update_id": 1})).status_code == 403
    assert (await shop.crypto_webhook({"payload": "x"}, token="wrong")).status_code == 403
