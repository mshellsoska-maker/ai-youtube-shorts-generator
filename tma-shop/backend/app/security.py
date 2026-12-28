from __future__ import annotations

import hashlib
import hmac
import json
import time
from dataclasses import dataclass
from urllib.parse import parse_qsl, urlencode


class InitDataError(ValueError):
    pass


@dataclass(frozen=True, slots=True)
class WebAppUser:
    id: int
    first_name: str
    username: str | None


@dataclass(frozen=True, slots=True)
class InitData:
    user: WebAppUser
    auth_date: int
    start_param: str | None


def _sign(fields: dict[str, str], bot_token: str) -> str:
    check_string = "\n".join(f"{key}={fields[key]}" for key in sorted(fields))
    secret = hmac.new(b"WebAppData", bot_token.encode(), hashlib.sha256).digest()
    return hmac.new(secret, check_string.encode(), hashlib.sha256).hexdigest()


def validate_init_data(raw: str, bot_token: str, ttl_seconds: int, now: float | None = None) -> InitData:
    """Verify Mini App initData as described in https://core.telegram.org/bots/webapps."""
    try:
        pairs = parse_qsl(raw, keep_blank_values=True, strict_parsing=True)
    except ValueError as exc:
        raise InitDataError("malformed initData") from exc
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise InitDataError("duplicate fields")
    received = fields.pop("hash", "")
    if not hmac.compare_digest(_sign(fields, bot_token).encode(), received.encode()):
        raise InitDataError("bad signature")

    # From here on the content is authentic, but may still be stale or lack a user.
    try:
        auth_date = int(fields["auth_date"])
        user = json.loads(fields["user"])
        web_user = WebAppUser(int(user["id"]), str(user.get("first_name", "")), user.get("username"))
    except (KeyError, ValueError, TypeError) as exc:
        raise InitDataError("incomplete initData") from exc
    age = (time.time() if now is None else now) - auth_date
    if age > ttl_seconds or age < -300:
        raise InitDataError("initData expired")
    return InitData(web_user, auth_date, fields.get("start_param"))


def build_init_data(
    bot_token: str,
    user_id: int,
    first_name: str = "Dev",
    username: str | None = None,
    start_param: str | None = None,
) -> str:
    """Create correctly signed initData. Needs the bot token, so it is safe to ship: used by tests and dev tools."""
    user: dict[str, object] = {"id": user_id, "first_name": first_name}
    if username:
        user["username"] = username
    fields = {
        "auth_date": str(int(time.time())),
        "user": json.dumps(user, ensure_ascii=False, separators=(",", ":")),
        # Ed25519 signature for third parties. We do not verify it, but the frontend SDK insists on the field.
        "signature": "dev",
    }
    if start_param:
        fields["start_param"] = start_param
    fields["hash"] = _sign(fields, bot_token)
    return urlencode(fields)
