from __future__ import annotations

import hashlib
import hmac
import json
import logging
from decimal import Decimal, InvalidOperation
from typing import Any

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings
from app.db import utcnow
from app.models import Order, Payment
from app.payments.base import GatewayError, GatewayStatus, PaymentConfirmation, PaymentGateway, PaymentStart
from app.services.rates import RatesService

logger = logging.getLogger(__name__)


class CryptoPayGateway(PaymentGateway):
    """Crypto Pay (@CryptoBot). Invoices are priced in fiat, Crypto Pay converts them to the chosen asset."""

    code = "crypto"
    title = "Криптовалюта"
    supports_polling = True

    def __init__(self, settings: Settings, http: httpx.AsyncClient, rates: RatesService) -> None:
        self._token = settings.crypto_pay_token or ""
        self._base_url = settings.crypto_pay_api_url
        self._http = http
        self._rates = rates
        self.assets = tuple(settings.crypto_pay_assets)
        self.subtitle = f"{', '.join(self.assets)} через @CryptoBot"

    @property
    def status(self) -> GatewayStatus:
        return GatewayStatus.AVAILABLE if self._token else GatewayStatus.HIDDEN

    async def _call(self, method: str, **params: Any) -> Any:
        try:
            response = await self._http.post(
                f"{self._base_url}/api/{method}", json=params, headers={"Crypto-Pay-API-Token": self._token}
            )
            data = response.json()
        except (httpx.HTTPError, ValueError) as exc:
            raise GatewayError() from exc
        if not data.get("ok"):
            logger.error("Crypto Pay %s failed: %s", method, data.get("error"))
            raise GatewayError()
        return data["result"]

    async def create_payment(self, session: AsyncSession, order: Order, payment: Payment) -> PaymentStart:
        quote = self._rates.quote(order.amount, await self._rates.get())
        invoice = await self._call(
            "createInvoice",
            currency_type="fiat",
            fiat=order.currency,
            amount=f"{order.amount:.2f}",
            accepted_assets=payment.asset,
            description=f"{order.product_title} · {order.variant_title}"[:1024],
            payload=payment.id,
            expires_in=max(60, int((order.expires_at - utcnow()).total_seconds())),
            allow_comments=False,
        )
        return PaymentStart(
            pay_url=invoice["mini_app_invoice_url"],
            external_id=str(invoice["invoice_id"]),
            asset_amount=quote.crypto.get(payment.asset),
        )

    async def check_payment(self, payment: Payment) -> PaymentConfirmation | None:
        result = await self._call("getInvoices", invoice_ids=payment.external_id)
        invoice = next((i for i in result["items"] if str(i["invoice_id"]) == payment.external_id), None)
        return self.confirmation_from_invoice(invoice) if invoice else None

    async def cancel_payment(self, payment: Payment) -> None:
        if payment.external_id:
            await self._call("deleteInvoice", invoice_id=int(payment.external_id))

    def verify_signature(self, body: bytes, signature: str) -> bool:
        if not self._token:
            return False
        secret = hashlib.sha256(self._token.encode()).digest()
        expected = hmac.new(secret, body, hashlib.sha256).hexdigest()
        return hmac.compare_digest(expected.encode(), signature.encode())

    def parse_webhook(self, body: bytes) -> PaymentConfirmation | None:
        update = json.loads(body)
        if update.get("update_type") != "invoice_paid":
            return None
        return self.confirmation_from_invoice(update["payload"])

    @staticmethod
    def confirmation_from_invoice(invoice: dict[str, Any]) -> PaymentConfirmation | None:
        if invoice.get("status") != "paid" or not invoice.get("payload"):
            return None
        try:
            amount = Decimal(str(invoice.get("paid_amount") or invoice["amount"]))
        except InvalidOperation:
            amount = Decimal(0)
        return PaymentConfirmation(
            payment_id=str(invoice["payload"]),
            external_id=str(invoice["invoice_id"]),
            asset=str(invoice.get("paid_asset") or ""),
            asset_amount=amount,
        )
