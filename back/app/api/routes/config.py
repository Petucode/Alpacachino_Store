"""Configuración pública para el frontend (2.8)."""

from fastapi import APIRouter, Depends
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.config import settings
from app.db.session import get_db

router = APIRouter(prefix="/config", tags=["config"])


@router.get("", response_model=dict)
def public_config(db: Session = Depends(get_db)) -> dict:
    """Datos de negocio que el cliente no debe tener escritos a mano."""
    wa_phone = ""
    wa_connected = False
    try:
        row = db.execute(
            text("SELECT phone_number, status FROM whatsapp_bridge_state WHERE id = 1")
        ).first()
        if row:
            wa_phone = str(row[0] or "").strip()
            wa_connected = str(row[1] or "").lower() == "connected"
    except Exception:
        pass

    effective_phone = (
        wa_phone
        or (settings.WHATSAPP_STORE_NUMBER or "").strip()
        or (settings.SELLER_PHONE or "").strip()
    )
    provider = settings.PAYMENT_PROVIDER.lower()
    return {
        "currency": settings.CURRENCY,
        "shipping_cost": settings.SHIPPING_COST,
        "free_shipping_from": settings.FREE_SHIPPING_FROM,
        "reservation_minutes": settings.reservation_minutes,
        "payment_provider": provider,
        "terms_version": settings.TERMS_VERSION,
        "seller": {
            "name": settings.SELLER_NAME,
            "email": settings.SELLER_EMAIL,
            "phone": effective_phone,
        },
        "whatsapp": {
            "phone": effective_phone,
            "connected": wa_connected,
        },
        "payment_instructions": (
            settings.manual_payment_instructions if provider == "manual" else None
        ),
    }
