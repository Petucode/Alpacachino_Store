"""Integración de Correo / Gmail para Alpacachino Store (Doble Cuenta + Filtros + Campañas).

Permite:
  - Conectar hasta 2 cuentas Gmail:
      * ``primary`` (``alpacachino.store@gmail.com``): compras, clientes, Blue Express y envíos.
      * ``social``  (``lucasvic99@gmail.com``): **solo** notificaciones de Facebook / Instagram /
        Marketplace (filtro estricto activado por defecto para no mezclar correos personales ni promos).
  - Clasificar y filtrar automáticamente sin gastar créditos de IA (ignora promociones como
    Buscalibre, Temu, Shein, Falabella, newsletters, etc.).
  - Leer correos relevantes, bloquear remitentes en 1 clic, responder dentro del mismo hilo Gmail,
    enviar correos personales 1 a 1 y lanzar campañas masivas (cupones, puntos, ofertas).
  - Funciona 24/7 desde Render vía **Google Apps Script Web App** (recomendado, sin OAuth complejo
    ni bloqueo de puertos SMTP) o vía **IMAP/SMTP con Contraseña de Aplicación**.
"""

from __future__ import annotations

import html
import imaplib
import json
import logging
import re
import secrets
import smtplib
import threading
import time
from datetime import datetime, timezone
from email import message_from_bytes
from email.header import decode_header
from email.message import EmailMessage
from email.utils import parseaddr, parsedate_to_datetime

import httpx
from fastapi import APIRouter, Body, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.api.deps import require_admin
from app.core.config import settings
from app.db.session import SessionLocal, get_db

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/admin/integrations/email", tags=["email-integration"])

DEFAULT_BLOCKED_KEYWORDS = (
    "buscalibre,temu,shein,aliexpress,falabella,ripley,paris,sodimac,lider,jumbo,"
    "uber,pedidosya,rappi,didi,spotify,netflix,disney+,amazon prime,despegar,latam,"
    "jetsmart,sky airline,mercadolibre ofertas,cyberday,black friday,cuponatic,groupon,"
    "banco estado promociones,newsletter,unidays,cornershop,easy.cl,pcfactory promociones"
)
DEFAULT_ALLOWED_SENDERS = (
    "bluex.cl,blue.cl,mercadopago,webpay,transbank,flow.cl,"
    "facebookmail.com,mail.instagram.com,instagram.com,meta.com,alpacachino"
)
DEFAULT_STORE_KEYWORDS = (
    "alpacachino,blue express,bluex,envío,envio,despacho,pedido,compra,comprobante,"
    "transferencia,manga,cómic,comic,tomo,marketplace,instagram,facebook,seguimiento,retiro"
)

SOCIAL_SENDERS = ("facebookmail.com", "mail.instagram.com", "instagram.com", "meta.com", "facebook.com")
SHIPPING_MARKERS = ("bluex", "blue express", "pyme.bluex", "etiqueta", "seguimiento", "despacho", "envio", "envío", "blue.cl")
ORDER_MARKERS = ("mercadopago", "mercado pago", "webpay", "transbank", "flow.cl", "transferencia", "comprobante", "pedido #", "pago aprobado", "nueva compra", "te enviaron")

_EMAIL_DDL = """
CREATE TABLE IF NOT EXISTS email_integration_accounts (
    slot text PRIMARY KEY,
    label text NOT NULL,
    email_address text,
    mode text NOT NULL DEFAULT 'apps_script',
    webhook_url text,
    webhook_secret text NOT NULL,
    imap_host text NOT NULL DEFAULT 'imap.gmail.com',
    smtp_host text NOT NULL DEFAULT 'smtp.gmail.com',
    app_password text,
    only_social_filter boolean NOT NULL DEFAULT false,
    can_send boolean NOT NULL DEFAULT true,
    is_active boolean NOT NULL DEFAULT false,
    last_sync_at timestamptz,
    last_error text,
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS email_filter_rules (
    id integer PRIMARY KEY DEFAULT 1,
    blocked_keywords text NOT NULL,
    allowed_senders text NOT NULL,
    store_keywords text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS email_messages_cache (
    id serial PRIMARY KEY,
    account_slot text NOT NULL,
    external_id text NOT NULL,
    thread_id text,
    sender_name text,
    sender_email text,
    recipient_email text,
    subject text,
    snippet text,
    body_text text,
    category text NOT NULL DEFAULT 'clientes',
    is_relevant boolean NOT NULL DEFAULT true,
    is_unread boolean NOT NULL DEFAULT true,
    received_at timestamptz,
    synced_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (account_slot, external_id)
);
CREATE INDEX IF NOT EXISTS ix_email_cache_cat ON email_messages_cache(category, is_relevant, received_at DESC);
CREATE TABLE IF NOT EXISTS email_campaigns (
    id serial PRIMARY KEY,
    name text NOT NULL,
    template_kind text NOT NULL DEFAULT 'personalizado',
    subject text NOT NULL,
    body_text text NOT NULL,
    coupon_code text,
    audience text NOT NULL DEFAULT 'all_users',
    total_recipients integer NOT NULL DEFAULT 0,
    sent_count integer NOT NULL DEFAULT 0,
    failed_count integer NOT NULL DEFAULT 0,
    status text NOT NULL DEFAULT 'running',
    last_error text,
    created_at timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz
);
"""

_ddl_done = False


def ensure_email_tables(db: Session) -> None:
    global _ddl_done
    if _ddl_done:
        return
    db.execute(text(_EMAIL_DDL))
    for tbl in (
        "email_integration_accounts",
        "email_filter_rules",
        "email_messages_cache",
        "email_campaigns",
    ):
        db.execute(text(f"ALTER TABLE {tbl} ENABLE ROW LEVEL SECURITY"))

    # Sembrar 2 slots: principal (tienda + Blue Express) y social (solo FB/IG)
    db.execute(
        text(
            "INSERT INTO email_integration_accounts "
            "(slot, label, email_address, mode, webhook_secret, only_social_filter, can_send, is_active) "
            "VALUES ('primary', 'Tienda y Blue Express', 'alpacachino.store@gmail.com', 'apps_script', :sec, false, true, false) "
            "ON CONFLICT (slot) DO NOTHING"
        ),
        {"sec": secrets.token_hex(20)},
    )
    db.execute(
        text(
            "INSERT INTO email_integration_accounts "
            "(slot, label, email_address, mode, webhook_secret, only_social_filter, can_send, is_active) "
            "VALUES ('social', 'Solo FB / IG (Opcional)', 'lucasvic99@gmail.com', 'apps_script', :sec, true, false, false) "
            "ON CONFLICT (slot) DO NOTHING"
        ),
        {"sec": secrets.token_hex(20)},
    )
    db.execute(
        text(
            "INSERT INTO email_filter_rules (id, blocked_keywords, allowed_senders, store_keywords) "
            "VALUES (1, :bk, :asend, :sk) ON CONFLICT (id) DO NOTHING"
        ),
        {
            "bk": DEFAULT_BLOCKED_KEYWORDS,
            "asend": DEFAULT_ALLOWED_SENDERS,
            "sk": DEFAULT_STORE_KEYWORDS,
        },
    )
    db.commit()
    _ddl_done = True


def _mask(val: str | None) -> str | None:
    if not val:
        return None
    s = str(val)
    return f"****{s[-4:]}" if len(s) > 4 else "****"


def _csv_tokens(raw: str | None) -> list[str]:
    return [t.strip().lower() for t in (raw or "").split(",") if t.strip()]


def _get_account(db: Session, slot: str) -> dict | None:
    ensure_email_tables(db)
    r = db.execute(
        text(
            "SELECT slot, label, email_address, mode, webhook_url, webhook_secret, "
            "       imap_host, smtp_host, app_password, only_social_filter, can_send, "
            "       is_active, last_sync_at, last_error, updated_at "
            "FROM email_integration_accounts WHERE slot = :s"
        ),
        {"s": slot},
    ).first()
    if not r:
        return None
    return {
        "slot": r[0],
        "label": r[1],
        "email_address": r[2] or "",
        "mode": r[3] or "apps_script",
        "webhook_url": r[4] or "",
        "webhook_secret": r[5] or "",
        "imap_host": r[6] or "imap.gmail.com",
        "smtp_host": r[7] or "smtp.gmail.com",
        "app_password": r[8] or "",
        "only_social_filter": bool(r[9]),
        "can_send": bool(r[10]),
        "is_active": bool(r[11]),
        "last_sync_at": r[12].isoformat() if r[12] else None,
        "last_error": r[13],
        "updated_at": r[14].isoformat() if r[14] else None,
    }


def _is_account_configured(acc: dict | None) -> bool:
    if not acc:
        return False
    if acc["mode"] == "apps_script":
        return bool((acc["webhook_url"] or "").startswith("http"))
    if acc["mode"] == "imap_smtp":
        return bool(acc["email_address"] and acc["app_password"])
    return False


def _get_rules(db: Session) -> dict:
    ensure_email_tables(db)
    r = db.execute(
        text("SELECT blocked_keywords, allowed_senders, store_keywords, updated_at FROM email_filter_rules WHERE id = 1")
    ).first()
    if not r:
        return {
            "blocked_keywords": DEFAULT_BLOCKED_KEYWORDS,
            "allowed_senders": DEFAULT_ALLOWED_SENDERS,
            "store_keywords": DEFAULT_STORE_KEYWORDS,
            "updated_at": None,
        }
    return {
        "blocked_keywords": r[0] or "",
        "allowed_senders": r[1] or "",
        "store_keywords": r[2] or "",
        "updated_at": r[3].isoformat() if r[3] else None,
    }


def _get_customer_emails(db: Session) -> set[str]:
    rows = db.execute(text("SELECT lower(email) FROM users WHERE email IS NOT NULL")).all()
    return {str(r[0]).strip().lower() for r in rows if r[0]}


def classify_email(
    *,
    sender_name: str,
    sender_email: str,
    subject: str,
    snippet: str,
    body_text: str,
    rules: dict,
    customer_emails: set[str],
    only_social: bool = False,
) -> tuple[str, bool]:
    """Clasifica un correo de forma determinística (0 créditos de IA).

    Devuelve ``(category, is_relevant)``.
    """
    se = (sender_email or "").lower()
    sn = (sender_name or "").lower()
    subj = (subject or "").lower()
    snip = (snippet or "").lower()
    body_low = (body_text or "").lower()[:1500]
    haystack = f"{se} {sn} {subj} {snip}"

    is_social = any(dom in se for dom in SOCIAL_SENDERS) or (
        ("facebook" in se or "instagram" in se) and ("alpacachino" in haystack or "marketplace" in haystack or "comentario" in haystack or "mensaje" in haystack)
    )
    mentions_store = "alpacachino" in haystack or "alpacachino" in body_low
    is_customer = bool(se and se in customer_emails)

    # Filtro estricto para cuenta personal (lucasvic99@gmail.com): SOLO FB / IG / Alpacachino
    if only_social:
        if is_social:
            return "redes", True
        if mentions_store and any(k in haystack for k in ("facebook", "instagram", "meta", "marketplace")):
            return "redes", True
        return "ignorado", False

    # Lista de bloqueo explícito (Buscalibre, Temu, Shein, Falabella, promos...)
    blocked_list = _csv_tokens(rules.get("blocked_keywords"))
    allowed_list = _csv_tokens(rules.get("allowed_senders"))
    is_explicit_allowed = any(tok in se for tok in allowed_list)

    if not is_customer and not mentions_store and not is_explicit_allowed:
        for bad in blocked_list:
            if bad in haystack:
                return "ignorado", False

    # Categorización por prioridad
    if any(m in haystack for m in SHIPPING_MARKERS) or ("bluex" in se or "blue.cl" in se):
        return "envios", True
    if is_social:
        return "redes", True
    if any(m in haystack for m in ORDER_MARKERS):
        return "compras", True
    if is_customer or mentions_store:
        return "clientes", True

    # Evitar colar newsletters/promos genéricas no listadas
    promo_signals = ("unsubscribe", "cancelar suscripción", "cancelar suscripcion", "darse de baja", "descuento exclusivo", "% off", "hasta 50%", "oferta relámpago", "promoción", "no-reply", "noreply@")
    store_kws = _csv_tokens(rules.get("store_keywords"))
    has_store_kw = any(kw in haystack for kw in store_kws)
    if any(p in f"{haystack} {body_low}" for p in promo_signals) and not has_store_kw and not is_explicit_allowed:
        return "ignorado", False

    if is_explicit_allowed or has_store_kw:
        return "clientes", True

    return "clientes", True


def render_gmail_apps_script(secret: str, only_social: bool = False) -> str:
    """Genera el Google Apps Script listo para pegar (GmailApp 24/7 sin SMTP ni OAuth)."""
    default_q = (
        "newer_than:21d (from:facebookmail.com OR from:mail.instagram.com OR from:instagram.com OR from:meta.com OR subject:Alpacachino)"
        if only_social
        else "in:inbox newer_than:21d"
    )
    role_desc = (
        "Solo notificaciones de Facebook / Instagram / Marketplace (cuenta personal)"
        if only_social
        else "Correo principal Alpacachino Store (lectura, respuestas y envíos masivos)"
    )
    return f"""/**
 * Alpacachino Store — Puente Gmail 24/7 ({role_desc})
 * =========================================================================
 * Pasos (1 sola vez, ~2 minutos):
 *   1. Inicia sesión con la cuenta Gmail correspondiente y abre:
 *      https://script.google.com/home/start
 *   2. Crea un "Nuevo proyecto", borra todo Code.gs y pega este código.
 *   3. Implementar -> Nueva implementación -> tipo "Aplicación web":
 *      - Ejecutar como: "Yo"
 *      - Quién tiene acceso: "Cualquier persona"
 *   4. Autoriza los permisos de Gmail y copia la URL que termina en /exec.
 *   5. Pégala en Alpacachino Store -> Admin -> Correo -> Cuentas y Filtros.
 */
const SECRET = '{secret}';
const DEFAULT_QUERY = '{default_q}';
const STORE_SENDER_NAME = 'Alpacachino Store';

function jsonResp(obj) {{
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}}

function doPost(e) {{
  try {{
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{{}}');
    if (body.secret !== SECRET) {{
      return jsonResp({{ ok: false, error: 'Secret inválido' }});
    }}
    const action = body.action || 'ping';

    if (action === 'ping') {{
      let activeEmail = '';
      try {{ activeEmail = Session.getActiveUser().getEmail() || ''; }} catch (err) {{}}
      return jsonResp({{
        ok: true,
        email: activeEmail,
        unread_inbox: GmailApp.getInboxUnreadCount(),
      }});
    }}

    if (action === 'fetch_recent') {{
      const q = body.query || DEFAULT_QUERY;
      const limit = Math.min(Number(body.limit || 40), 80);
      const threads = GmailApp.search(q, 0, limit);
      const messages = [];
      for (let i = 0; i < threads.length; i++) {{
        const th = threads[i];
        const msgs = th.getMessages();
        const m = msgs[msgs.length - 1];
        const rawBody = (m.getPlainBody() || '').slice(0, 8000);
        const snippet = rawBody.replace(/\\s+/g, ' ').trim().slice(0, 220);
        messages.push({{
          id: m.getId(),
          thread_id: th.getId(),
          from: m.getFrom() || '',
          to: m.getTo() || '',
          subject: m.getSubject() || '(Sin asunto)',
          snippet: snippet,
          body_text: rawBody,
          date: m.getDate() ? m.getDate().toISOString() : null,
          is_unread: th.isUnread(),
        }});
      }}
      return jsonResp({{ ok: true, count: messages.length, messages: messages }});
    }}

    if (action === 'reply_thread') {{
      const th = GmailApp.getThreadById(body.thread_id);
      if (!th) return jsonResp({{ ok: false, error: 'Hilo no encontrado en Gmail' }});
      const opts = {{ name: body.from_name || STORE_SENDER_NAME }};
      if (body.html_body) opts.htmlBody = body.html_body;
      th.reply(body.body_text || '', opts);
      try {{ th.markRead(); }} catch (err) {{}}
      return jsonResp({{ ok: true, thread_id: th.getId() }});
    }}

    if (action === 'send_email') {{
      const opts = {{ name: body.from_name || STORE_SENDER_NAME }};
      if (body.html_body) opts.htmlBody = body.html_body;
      if (body.reply_to) opts.replyTo = body.reply_to;
      GmailApp.sendEmail(body.to, body.subject || 'Mensaje de Alpacachino Store', body.body_text || '', opts);
      return jsonResp({{ ok: true, to: body.to }});
    }}

    if (action === 'mark_read') {{
      const th = GmailApp.getThreadById(body.thread_id);
      if (th) th.markRead();
      return jsonResp({{ ok: true }});
    }}

    return jsonResp({{ ok: false, error: 'Acción desconocida: ' + action }});
  }} catch (err) {{
    return jsonResp({{ ok: false, error: String(err && err.message ? err.message : err) }});
  }}
}}
"""


def _post_gmail_apps_script(webhook_url: str, payload: dict) -> dict:
    url = (webhook_url or "").strip()
    if not url.startswith("http"):
        raise ValueError("URL de Apps Script no configurada.")
    resp = httpx.post(url, json=payload, follow_redirects=True, timeout=50)
    txt = resp.text or ""
    low = txt[:300].lower()
    if resp.status_code == 403 or "accounts.google.com" in str(resp.url) or ("<!doctype html" in low and "json" not in resp.headers.get("content-type", "")):
        raise ValueError(
            "Google devolvió acceso denegado (HTTP 403 / HTML). En Apps Script implementa como "
            "Aplicación web → Ejecutar como: «Yo» → Quién tiene acceso: «Cualquier persona»."
        )
    if resp.status_code not in (200, 201):
        raise ValueError(f"Apps Script respondió HTTP {resp.status_code}: {txt[:200]}")
    data = resp.json()
    if not data.get("ok"):
        raise ValueError(str(data.get("error") or "Error en Apps Script Gmail"))
    return data


def _decode_mime_header(raw_val: str | None) -> str:
    if not raw_val:
        return ""
    parts = decode_header(raw_val)
    out = []
    for content, enc in parts:
        if isinstance(content, bytes):
            out.append(content.decode(enc or "utf-8", errors="replace"))
        else:
            out.append(str(content))
    return "".join(out).strip()


def _fetch_imap_recent(acc: dict, limit: int = 35) -> list[dict]:
    mail = imaplib.IMAP4_SSL(acc["imap_host"] or "imap.gmail.com", 993)
    try:
        mail.login(acc["email_address"], acc["app_password"])
        mail.select("INBOX")
        _, data = mail.search(None, "ALL")
        ids = (data[0] or b"").split()
        recent_ids = ids[-limit:][::-1]
        out: list[dict] = []
        for num in recent_ids:
            _, msg_data = mail.fetch(num, "(RFC822 FLAGS)")
            if not msg_data or not isinstance(msg_data[0], tuple):
                continue
            flags_raw = msg_data[0][0].decode("utf-8", errors="ignore")
            is_unread = "\\Seen" not in flags_raw
            msg = message_from_bytes(msg_data[0][1])
            body_text = ""
            if msg.is_multipart():
                for part in msg.walk():
                    if part.get_content_type() == "text/plain" and "attachment" not in str(part.get("Content-Disposition") or ""):
                        pl = part.get_payload(decode=True)
                        if pl:
                            body_text = pl.decode(part.get_content_charset() or "utf-8", errors="replace")
                            break
            else:
                pl = msg.get_payload(decode=True)
                if pl:
                    body_text = pl.decode(msg.get_content_charset() or "utf-8", errors="replace")
            body_text = body_text[:8000]
            date_iso = None
            try:
                dt = parsedate_to_datetime(msg.get("Date") or "")
                date_iso = dt.astimezone(timezone.utc).isoformat()
            except Exception:
                pass
            out.append({
                "id": _decode_mime_header(msg.get("Message-ID")) or num.decode(),
                "thread_id": _decode_mime_header(msg.get("Message-ID")) or num.decode(),
                "from": _decode_mime_header(msg.get("From")),
                "to": _decode_mime_header(msg.get("To")),
                "subject": _decode_mime_header(msg.get("Subject")) or "(Sin asunto)",
                "snippet": re.sub(r"\s+", " ", body_text).strip()[:220],
                "body_text": body_text,
                "date": date_iso,
                "is_unread": is_unread,
            })
        return out
    finally:
        try:
            mail.logout()
        except Exception:
            pass


def _send_smtp(acc: dict, to: str, subject: str, body_text: str, html_body: str | None = None, reply_to_msg_id: str | None = None) -> None:
    msg = EmailMessage()
    msg["From"] = f"Alpacachino Store <{acc['email_address']}>"
    msg["To"] = to
    msg["Subject"] = subject
    if reply_to_msg_id:
        msg["In-Reply-To"] = reply_to_msg_id
        msg["References"] = reply_to_msg_id
    msg.set_content(body_text)
    if html_body:
        msg.add_alternative(html_body, subtype="html")
    with smtplib.SMTP_SSL(acc["smtp_host"] or "smtp.gmail.com", 465, timeout=20) as smtp:
        smtp.login(acc["email_address"], acc["app_password"])
        smtp.send_message(msg)


def render_store_html_email(
    subject: str,
    body_text: str,
    *,
    coupon_code: str | None = None,
    cta_url: str | None = None,
    cta_label: str = "Ir a Alpacachino Store",
) -> str:
    """Plantilla HTML limpia y responsiva con marca Alpacachino Store."""
    site = (cta_url or settings.PUBLIC_SITE_URL or "https://alpacachino-store.vercel.app").rstrip("/")
    paragraphs = "".join(
        f'<p style="margin:0 0 14px;line-height:1.6;color:#1e293b;font-size:15px;">{html.escape(p).replace(chr(10), "<br>")}</p>'
        for p in (body_text or "").strip().split("\n\n")
        if p.strip()
    )
    coupon_html = ""
    if coupon_code and coupon_code.strip():
        c_esc = html.escape(coupon_code.strip().upper())
        coupon_html = (
            '<div style="margin:20px 0;padding:16px;border-radius:14px;'
            'background:#f5f3ff;border:2px dashed #7c3aed;text-align:center;">'
            '<div style="font-size:11px;text-transform:uppercase;letter-spacing:1px;color:#6d28d9;font-weight:700;">Tu código de cupón</div>'
            f'<div style="font-size:24px;font-weight:800;letter-spacing:2px;color:#4c1d95;margin-top:6px;font-family:monospace;">{c_esc}</div>'
            "</div>"
        )
    cta_html = (
        f'<div style="margin:24px 0 8px;text-align:center;">'
        f'<a href="{html.escape(site)}" style="display:inline-block;padding:12px 28px;border-radius:10px;'
        f'background:#6d28d9;color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;">{html.escape(cta_label)}</a>'
        f"</div>"
    )
    return f"""<!DOCTYPE html>
<html lang="es"><body style="margin:0;padding:24px;background:#f8fafc;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;">
  <div style="max-width:580px;margin:0 auto;background:#ffffff;border-radius:18px;overflow:hidden;border:1px solid #e2e8f0;">
    <div style="background:linear-gradient(135deg,#4c1d95,#7c3aed);padding:20px 26px;color:#ffffff;">
      <div style="font-size:20px;font-weight:800;">🦙 Alpacachino Store</div>
      <div style="font-size:12px;opacity:0.9;margin-top:2px;">{html.escape(subject)}</div>
    </div>
    <div style="padding:26px;">
      {paragraphs}
      {coupon_html}
      {cta_html}
    </div>
    <div style="padding:14px 26px;background:#f1f5f9;font-size:12px;color:#64748b;text-align:center;">
      Alpacachino Store · Mangas, Cómics y Coleccionables · Santiago de Chile<br>
      <a href="{html.escape(site)}" style="color:#6d28d9;text-decoration:none;">{html.escape(site)}</a>
    </div>
  </div>
</body></html>"""


def send_via_primary_integration(to: str, subject: str, body_text: str, html_body: str | None = None) -> bool:
    """Usado como fallback por app/services/email.py cuando SMTP_HOST no está configurado."""
    db = SessionLocal()
    try:
        acc = _get_account(db, "primary")
        if not acc or not acc["is_active"] or not _is_account_configured(acc):
            return False
        if acc["mode"] == "apps_script":
            _post_gmail_apps_script(
                acc["webhook_url"],
                {
                    "secret": acc["webhook_secret"],
                    "action": "send_email",
                    "to": to,
                    "subject": subject,
                    "body_text": body_text,
                    "html_body": html_body,
                    "from_name": "Alpacachino Store",
                },
            )
            return True
        _send_smtp(acc, to, subject, body_text, html_body=html_body)
        return True
    except Exception as exc:
        logger.warning("Fallback email_integration fallo hacia %s: %s", to, exc)
        return False
    finally:
        db.close()


def _send_with_account(
    acc: dict,
    *,
    to: str,
    subject: str,
    body_text: str,
    html_body: str | None = None,
    thread_id: str | None = None,
    external_id: str | None = None,
) -> None:
    if acc["mode"] == "apps_script":
        if thread_id:
            _post_gmail_apps_script(
                acc["webhook_url"],
                {
                    "secret": acc["webhook_secret"],
                    "action": "reply_thread",
                    "thread_id": thread_id,
                    "body_text": body_text,
                    "html_body": html_body,
                    "from_name": "Alpacachino Store",
                },
            )
        else:
            _post_gmail_apps_script(
                acc["webhook_url"],
                {
                    "secret": acc["webhook_secret"],
                    "action": "send_email",
                    "to": to,
                    "subject": subject,
                    "body_text": body_text,
                    "html_body": html_body,
                    "from_name": "Alpacachino Store",
                },
            )
    else:
        _send_smtp(acc, to, subject, body_text, html_body=html_body, reply_to_msg_id=external_id if thread_id else None)


# ── Endpoints Admin ──────────────────────────────────────────────────────────

class AccountUpdateBody(BaseModel):
    email_address: str | None = None
    mode: str | None = None  # apps_script | imap_smtp
    webhook_url: str | None = None
    app_password: str | None = None
    only_social_filter: bool | None = None
    can_send: bool | None = None
    is_active: bool | None = None


class FilterRulesBody(BaseModel):
    blocked_keywords: str
    allowed_senders: str
    store_keywords: str


class BlockSenderBody(BaseModel):
    sender: str


class ReplyEmailBody(BaseModel):
    body_text: str
    as_html: bool = True


class SendEmailBody(BaseModel):
    to: str
    subject: str
    body_text: str
    account_slot: str = "primary"
    coupon_code: str | None = None
    as_html: bool = True


class CampaignCreateBody(BaseModel):
    name: str
    template_kind: str = "personalizado"  # cupon | puntos | ofertas | personalizado
    subject: str
    body_text: str
    coupon_code: str | None = None
    audience: str = "all_users"  # all_users | buyers | non_buyers | custom
    custom_emails: list[str] = []
    cta_label: str = "Ir a Alpacachino Store"


def _audience_recipients(db: Session, audience: str, custom_emails: list[str] | None = None) -> list[dict]:
    if audience == "custom":
        clean = []
        seen = set()
        for raw in custom_emails or []:
            e = (raw or "").strip().lower()
            if e and "@" in e and e not in seen:
                seen.add(e)
                clean.append({"email": e, "username": e.split("@")[0]})
        return clean

    if audience == "buyers":
        rows = db.execute(
            text(
                "SELECT DISTINCT lower(u.email), u.username FROM users u "
                "JOIN orders o ON o.user_id = u.id "
                "WHERE u.is_active = true AND o.status::text IN ('paid', 'shipped', 'delivered') "
                "ORDER BY lower(u.email)"
            )
        ).all()
    elif audience == "non_buyers":
        rows = db.execute(
            text(
                "SELECT lower(u.email), u.username FROM users u "
                "WHERE u.is_active = true AND NOT EXISTS ("
                "  SELECT 1 FROM orders o WHERE o.user_id = u.id AND o.status::text IN ('paid', 'shipped', 'delivered')"
                ") ORDER BY lower(u.email)"
            )
        ).all()
    else:
        rows = db.execute(
            text("SELECT lower(email), username FROM users WHERE is_active = true ORDER BY lower(email)")
        ).all()

    return [{"email": r[0], "username": r[1] or r[0].split("@")[0]} for r in rows if r[0]]


@router.get("/status")
def get_email_status(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_email_tables(db)
    primary = _get_account(db, "primary")
    social = _get_account(db, "social")
    rules = _get_rules(db)

    cat_rows = db.execute(
        text(
            "SELECT category, COUNT(*), COUNT(*) FILTER (WHERE is_unread = true) "
            "FROM email_messages_cache GROUP BY category"
        )
    ).all()
    counts = {c: 0 for c in ("compras", "envios", "redes", "clientes", "ignorado")}
    unread_by_cat = {c: 0 for c in counts}
    for cat, total, unr in cat_rows:
        counts[cat] = int(total or 0)
        unread_by_cat[cat] = int(unr or 0)
    unread_relevant = sum(unread_by_cat[c] for c in ("compras", "envios", "redes", "clientes"))

    all_u = len(_audience_recipients(db, "all_users"))
    buyers_u = len(_audience_recipients(db, "buyers"))
    non_buyers_u = max(0, all_u - buyers_u)

    running_camp = db.execute(
        text(
            "SELECT id, name, total_recipients, sent_count, failed_count, status "
            "FROM email_campaigns WHERE status = 'running' ORDER BY id DESC LIMIT 1"
        )
    ).first()

    def _fmt_acc(a: dict | None, only_soc_default: bool):
        if not a:
            return None
        return {
            "slot": a["slot"],
            "label": a["label"],
            "email_address": a["email_address"],
            "mode": a["mode"],
            "webhook_url": a["webhook_url"],
            "webhook_url_masked": _mask(a["webhook_url"]),
            "has_app_password": bool(a["app_password"]),
            "app_password_masked": _mask(a["app_password"]),
            "only_social_filter": a["only_social_filter"],
            "can_send": a["can_send"],
            "is_active": a["is_active"],
            "is_configured": _is_account_configured(a),
            "last_sync_at": a["last_sync_at"],
            "last_error": a["last_error"],
            "updated_at": a["updated_at"],
            "apps_script_code": render_gmail_apps_script(a["webhook_secret"], only_social=only_soc_default),
        }

    return {
        "any_connected": bool((primary and primary["is_active"] and _is_account_configured(primary)) or (social and social["is_active"] and _is_account_configured(social))),
        "accounts": {
            "primary": _fmt_acc(primary, False),
            "social": _fmt_acc(social, True),
        },
        "rules": rules,
        "counts": counts,
        "unread_by_category": unread_by_cat,
        "unread_relevant": unread_relevant,
        "audiences": {
            "all_users": all_u,
            "buyers": buyers_u,
            "non_buyers": non_buyers_u,
        },
        "active_campaign": {
            "id": running_camp[0],
            "name": running_camp[1],
            "total": running_camp[2],
            "sent": running_camp[3],
            "failed": running_camp[4],
            "status": running_camp[5],
        } if running_camp else None,
    }


@router.put("/account/{slot}")
def update_email_account(
    slot: str,
    body: AccountUpdateBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    if slot not in ("primary", "social"):
        raise HTTPException(400, "Slot inválido. Usa 'primary' o 'social'.")
    cur = _get_account(db, slot)
    if not cur:
        raise HTTPException(404, "Cuenta no encontrada")
    data = body.model_dump(exclude_unset=True)

    email_address = (data.get("email_address") if data.get("email_address") is not None else cur["email_address"]).strip()
    mode = (data.get("mode") or cur["mode"]).strip().lower()
    if mode not in ("apps_script", "imap_smtp"):
        raise HTTPException(400, "Modo inválido. Usa apps_script o imap_smtp.")
    webhook_url = cur["webhook_url"]
    if "webhook_url" in data:
        webhook_url = (data["webhook_url"] or "").strip()
    app_password = cur["app_password"]
    if "app_password" in data and (data["app_password"] or "").strip():
        app_password = data["app_password"].replace(" ", "").strip()
    only_social = cur["only_social_filter"] if data.get("only_social_filter") is None else bool(data["only_social_filter"])
    can_send = cur["can_send"] if data.get("can_send") is None else bool(data["can_send"])
    configured = (mode == "apps_script" and webhook_url.startswith("http")) or (mode == "imap_smtp" and bool(email_address and app_password))
    is_active = configured if data.get("is_active") is None else bool(data["is_active"])

    db.execute(
        text(
            "UPDATE email_integration_accounts SET "
            "  email_address = :em, mode = :md, webhook_url = :wu, app_password = :ap, "
            "  only_social_filter = :os, can_send = :cs, is_active = :act, last_error = NULL, updated_at = now() "
            "WHERE slot = :sl"
        ),
        {
            "em": email_address,
            "md": mode,
            "wu": webhook_url or None,
            "ap": app_password or None,
            "os": only_social,
            "cs": can_send,
            "act": is_active,
            "sl": slot,
        },
    )
    db.commit()
    return {"ok": True, "slot": slot, "is_active": is_active, "is_configured": configured}


@router.delete("/account/{slot}")
def disconnect_email_account(slot: str, db: Session = Depends(get_db), _=Depends(require_admin)):
    if slot not in ("primary", "social"):
        raise HTTPException(400, "Slot inválido.")
    ensure_email_tables(db)
    db.execute(
        text(
            "UPDATE email_integration_accounts SET "
            "  webhook_url = NULL, app_password = NULL, is_active = false, last_error = NULL, updated_at = now() "
            "WHERE slot = :sl"
        ),
        {"sl": slot},
    )
    db.commit()
    return {"ok": True, "slot": slot, "disconnected": True}


@router.post("/account/{slot}/test")
def test_email_account(slot: str, db: Session = Depends(get_db), _=Depends(require_admin)):
    if slot not in ("primary", "social"):
        raise HTTPException(400, "Slot inválido.")
    acc = _get_account(db, slot)
    if not _is_account_configured(acc):
        return {"ok": False, "error": "Pega primero la URL /exec de Apps Script (o correo + contraseña de aplicación)."}
    try:
        if acc["mode"] == "apps_script":
            res = _post_gmail_apps_script(acc["webhook_url"], {"secret": acc["webhook_secret"], "action": "ping"})
            detected_email = res.get("email") or acc["email_address"]
            if detected_email and detected_email != acc["email_address"]:
                db.execute(
                    text("UPDATE email_integration_accounts SET email_address = :em, is_active = true, last_error = NULL WHERE slot = :sl"),
                    {"em": detected_email, "sl": slot},
                )
            else:
                db.execute(
                    text("UPDATE email_integration_accounts SET is_active = true, last_error = NULL WHERE slot = :sl"),
                    {"sl": slot},
                )
            db.commit()
            return {
                "ok": True,
                "email": detected_email,
                "unread_inbox": res.get("unread_inbox", 0),
                "detail": f"Conectado a {detected_email or 'Gmail'} ({res.get('unread_inbox', 0)} sin leer en recibidos).",
            }
        else:
            mail = imaplib.IMAP4_SSL(acc["imap_host"] or "imap.gmail.com", 993)
            mail.login(acc["email_address"], acc["app_password"])
            mail.logout()
            db.execute(text("UPDATE email_integration_accounts SET is_active = true, last_error = NULL WHERE slot = :sl"), {"sl": slot})
            db.commit()
            return {"ok": True, "email": acc["email_address"], "detail": f"Conexión IMAP/SMTP OK con {acc['email_address']}."}
    except Exception as exc:
        err = str(exc)[:280]
        db.execute(text("UPDATE email_integration_accounts SET last_error = :e WHERE slot = :sl"), {"e": err, "sl": slot})
        db.commit()
        return {"ok": False, "error": err}


@router.put("/filters")
def update_email_filters(body: FilterRulesBody = Body(...), db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_email_tables(db)
    db.execute(
        text(
            "UPDATE email_filter_rules SET blocked_keywords = :bk, allowed_senders = :asend, store_keywords = :sk, updated_at = now() WHERE id = 1"
        ),
        {"bk": body.blocked_keywords.strip(), "asend": body.allowed_senders.strip(), "sk": body.store_keywords.strip()},
    )
    db.commit()

    # Reclasificar correos ya cacheados
    rules = _get_rules(db)
    cust = _get_customer_emails(db)
    prim = _get_account(db, "primary")
    soc = _get_account(db, "social")
    only_soc_map = {
        "primary": bool(prim and prim["only_social_filter"]),
        "social": bool(soc["only_social_filter"]) if soc else True,
    }
    rows = db.execute(
        text("SELECT id, account_slot, sender_name, sender_email, subject, snippet, body_text FROM email_messages_cache")
    ).all()
    for mid, slot, sname, semail, subj, snip, btxt in rows:
        cat, rel = classify_email(
            sender_name=sname or "",
            sender_email=semail or "",
            subject=subj or "",
            snippet=snip or "",
            body_text=btxt or "",
            rules=rules,
            customer_emails=cust,
            only_social=only_soc_map.get(slot, False),
        )
        db.execute(
            text("UPDATE email_messages_cache SET category = :c, is_relevant = :r WHERE id = :id"),
            {"c": cat, "r": rel, "id": mid},
        )
    db.commit()
    return {"ok": True, "reclassified": len(rows)}


@router.post("/filters/block-sender")
def block_email_sender(body: BlockSenderBody = Body(...), db: Session = Depends(get_db), _=Depends(require_admin)):
    target = (body.sender or "").strip().lower()
    if not target:
        raise HTTPException(400, "Remitente inválido.")
    rules = _get_rules(db)
    toks = _csv_tokens(rules["blocked_keywords"])
    if target not in toks:
        toks.append(target)
        db.execute(
            text("UPDATE email_filter_rules SET blocked_keywords = :bk, updated_at = now() WHERE id = 1"),
            {"bk": ",".join(toks)},
        )
    db.execute(
        text(
            "UPDATE email_messages_cache SET category = 'ignorado', is_relevant = false, is_unread = false "
            "WHERE lower(sender_email) LIKE :pat"
        ),
        {"pat": f"%{target}%"},
    )
    db.commit()
    return {"ok": True, "blocked": target}


@router.post("/sync")
def sync_emails(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_email_tables(db)
    rules = _get_rules(db)
    cust = _get_customer_emails(db)
    fetched = relevant = ignored = 0
    errors: list[dict] = []

    for slot in ("primary", "social"):
        acc = _get_account(db, slot)
        if not acc or not acc["is_active"] or not _is_account_configured(acc):
            continue
        try:
            if acc["mode"] == "apps_script":
                res = _post_gmail_apps_script(
                    acc["webhook_url"],
                    {"secret": acc["webhook_secret"], "action": "fetch_recent", "limit": 45},
                )
                msgs = res.get("messages") or []
            else:
                msgs = _fetch_imap_recent(acc, limit=35)

            for m in msgs:
                fetched += 1
                s_name, s_email = parseaddr(m.get("from") or "")
                s_email = (s_email or "").strip().lower()
                s_name = (s_name or s_email.split("@")[0] if s_email else "").strip()
                cat, is_rel = classify_email(
                    sender_name=s_name,
                    sender_email=s_email,
                    subject=m.get("subject") or "",
                    snippet=m.get("snippet") or "",
                    body_text=m.get("body_text") or "",
                    rules=rules,
                    customer_emails=cust,
                    only_social=bool(acc["only_social_filter"]),
                )
                # Para la cuenta personal (only_social), NO guardar basura personal ni promos
                if acc["only_social_filter"] and not is_rel:
                    ignored += 1
                    continue

                if is_rel:
                    relevant += 1
                else:
                    ignored += 1

                rec_at = None
                if m.get("date"):
                    try:
                        rec_at = datetime.fromisoformat(str(m["date"]).replace("Z", "+00:00"))
                    except Exception:
                        rec_at = None

                db.execute(
                    text(
                        "INSERT INTO email_messages_cache ("
                        "  account_slot, external_id, thread_id, sender_name, sender_email, "
                        "  recipient_email, subject, snippet, body_text, category, is_relevant, is_unread, received_at, synced_at"
                        ") VALUES ("
                        "  :sl, :eid, :tid, :sn, :se, :re, :su, :sp, :bt, :ca, :ir, :iu, COALESCE(:ra, now()), now()"
                        ") ON CONFLICT (account_slot, external_id) DO UPDATE SET "
                        "  category = EXCLUDED.category, is_relevant = EXCLUDED.is_relevant, "
                        "  is_unread = EXCLUDED.is_unread, synced_at = now()"
                    ),
                    {
                        "sl": slot,
                        "eid": str(m.get("id") or secrets.token_hex(8)),
                        "tid": str(m.get("thread_id") or m.get("id") or ""),
                        "sn": s_name[:120],
                        "se": s_email[:180],
                        "re": (m.get("to") or "")[:180],
                        "su": (m.get("subject") or "(Sin asunto)")[:260],
                        "sp": (m.get("snippet") or "")[:280],
                        "bt": (m.get("body_text") or "")[:8000],
                        "ca": cat,
                        "ir": is_rel,
                        "iu": bool(m.get("is_unread", True)),
                        "ra": rec_at,
                    },
                )
            db.execute(
                text("UPDATE email_integration_accounts SET last_sync_at = now(), last_error = NULL WHERE slot = :sl"),
                {"sl": slot},
            )
            db.commit()
        except Exception as exc:
            err = str(exc)[:280]
            errors.append({"slot": slot, "error": err})
            db.execute(text("UPDATE email_integration_accounts SET last_error = :e WHERE slot = :sl"), {"e": err, "sl": slot})
            db.commit()

    return {"ok": len(errors) == 0, "fetched": fetched, "relevant": relevant, "ignored": ignored, "errors": errors}


@router.get("/messages")
def list_email_messages(
    category: str = Query("relevant"),
    account_slot: str | None = Query(None),
    q: str | None = Query(None, max_length=100),
    limit: int = Query(60, ge=1, le=200),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_email_tables(db)
    conds = []
    params: dict = {"lim": limit}
    if category == "relevant":
        conds.append("is_relevant = true")
    elif category in ("compras", "envios", "redes", "clientes", "ignorado"):
        conds.append("category = :cat")
        params["cat"] = category
    if account_slot in ("primary", "social"):
        conds.append("account_slot = :sl")
        params["sl"] = account_slot
    if q and q.strip():
        conds.append("(lower(subject) LIKE :q OR lower(sender_name) LIKE :q OR lower(sender_email) LIKE :q OR lower(snippet) LIKE :q)")
        params["q"] = f"%{q.strip().lower()}%"

    where_sql = f"WHERE {' AND '.join(conds)}" if conds else ""
    rows = db.execute(
        text(
            f"SELECT id, account_slot, external_id, thread_id, sender_name, sender_email, "
            f"       subject, snippet, body_text, category, is_relevant, is_unread, received_at "
            f"FROM email_messages_cache {where_sql} "
            f"ORDER BY received_at DESC NULLS LAST, id DESC LIMIT :lim"
        ),
        params,
    ).all()

    return {
        "items": [
            {
                "id": r[0],
                "account_slot": r[1],
                "external_id": r[2],
                "thread_id": r[3],
                "sender_name": r[4],
                "sender_email": r[5],
                "subject": r[6],
                "snippet": r[7],
                "body_text": r[8],
                "category": r[9],
                "is_relevant": bool(r[10]),
                "is_unread": bool(r[11]),
                "received_at": r[12].isoformat() if r[12] else None,
            }
            for r in rows
        ]
    }


@router.post("/messages/{msg_id}/mark-read")
def mark_email_read(msg_id: int, db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_email_tables(db)
    row = db.execute(text("SELECT account_slot, thread_id FROM email_messages_cache WHERE id = :id"), {"id": msg_id}).first()
    if not row:
        raise HTTPException(404, "Correo no encontrado")
    db.execute(text("UPDATE email_messages_cache SET is_unread = false WHERE id = :id"), {"id": msg_id})
    db.commit()
    acc = _get_account(db, row[0])
    if acc and acc["mode"] == "apps_script" and _is_account_configured(acc) and row[1]:
        try:
            _post_gmail_apps_script(acc["webhook_url"], {"secret": acc["webhook_secret"], "action": "mark_read", "thread_id": row[1]})
        except Exception:
            pass
    return {"ok": True}


@router.post("/messages/{msg_id}/reply")
def reply_email_message(msg_id: int, body: ReplyEmailBody = Body(...), db: Session = Depends(get_db), _=Depends(require_admin)):
    if not body.body_text.strip():
        raise HTTPException(400, "Escribe un mensaje para responder.")
    row = db.execute(
        text("SELECT account_slot, thread_id, external_id, sender_email, subject FROM email_messages_cache WHERE id = :id"),
        {"id": msg_id},
    ).first()
    if not row:
        raise HTTPException(404, "Correo no encontrado")
    slot, thread_id, ext_id, sender_email, subj = row

    # Si la cuenta 'social' no tiene envío habilitado, responder desde 'primary'
    acc = _get_account(db, slot)
    use_thread = bool(thread_id)
    if (not acc or not acc["can_send"] or not _is_account_configured(acc)):
        acc = _get_account(db, "primary")
        use_thread = False
    if not acc or not _is_account_configured(acc):
        raise HTTPException(422, "Configura primero tu cuenta principal (alpacachino.store@gmail.com) para responder correos.")

    reply_subj = subj if str(subj or "").lower().startswith("re:") else f"Re: {subj}"
    html_b = render_store_html_email(reply_subj, body.body_text) if body.as_html else None
    _send_with_account(
        acc,
        to=sender_email,
        subject=reply_subj,
        body_text=body.body_text,
        html_body=html_b,
        thread_id=thread_id if use_thread else None,
        external_id=ext_id,
    )
    db.execute(text("UPDATE email_messages_cache SET is_unread = false WHERE id = :id"), {"id": msg_id})
    db.commit()
    return {"ok": True, "sent_from": acc["email_address"], "to": sender_email}


@router.post("/send")
def send_personal_email(body: SendEmailBody = Body(...), db: Session = Depends(get_db), _=Depends(require_admin)):
    to_clean = (body.to or "").strip()
    if "@" not in to_clean:
        raise HTTPException(400, "Correo destino inválido.")
    if not body.subject.strip() or not body.body_text.strip():
        raise HTTPException(400, "Asunto y mensaje son obligatorios.")
    acc = _get_account(db, body.account_slot if body.account_slot in ("primary", "social") else "primary")
    if not acc or not _is_account_configured(acc):
        raise HTTPException(422, "La cuenta seleccionada no está configurada.")

    rendered_txt = body.body_text.replace("{{cupon}}", (body.coupon_code or "").upper()).replace(
        "{{tienda_url}}", settings.PUBLIC_SITE_URL or "https://alpacachino-store.vercel.app"
    )
    html_b = render_store_html_email(body.subject, rendered_txt, coupon_code=body.coupon_code) if body.as_html else None
    _send_with_account(acc, to=to_clean, subject=body.subject.strip(), body_text=rendered_txt, html_body=html_b)
    return {"ok": True, "to": to_clean, "sent_from": acc["email_address"]}


@router.get("/audiences")
def get_email_audiences(db: Session = Depends(get_db), _=Depends(require_admin)):
    all_u = _audience_recipients(db, "all_users")
    buyers_u = _audience_recipients(db, "buyers")
    non_buyers_u = _audience_recipients(db, "non_buyers")
    return {
        "counts": {
            "all_users": len(all_u),
            "buyers": len(buyers_u),
            "non_buyers": len(non_buyers_u),
        },
        "users": all_u[:250],
    }


def _bg_campaign_worker(campaign_id: int, recipients: list[dict], subject: str, body_text: str, coupon_code: str | None, cta_label: str) -> None:
    db = SessionLocal()
    try:
        acc = _get_account(db, "primary")
        if not acc or not _is_account_configured(acc):
            db.execute(
                text("UPDATE email_campaigns SET status = 'error', last_error = 'Cuenta principal no configurada', finished_at = now() WHERE id = :id"),
                {"id": campaign_id},
            )
            db.commit()
            return

        site_url = settings.PUBLIC_SITE_URL or "https://alpacachino-store.vercel.app"
        sent = failed = 0
        last_err = None
        for r in recipients:
            to_email = r["email"]
            nombre = r.get("username") or "lector"
            p_subj = subject.replace("{{nombre}}", nombre).replace("{{cupon}}", (coupon_code or "").upper())
            p_body = (
                body_text
                .replace("{{nombre}}", nombre)
                .replace("{{cupon}}", (coupon_code or "").upper())
                .replace("{{tienda_url}}", site_url)
            )
            html_b = render_store_html_email(p_subj, p_body, coupon_code=coupon_code, cta_url=site_url, cta_label=cta_label)
            try:
                _send_with_account(acc, to=to_email, subject=p_subj, body_text=p_body, html_body=html_b)
                sent += 1
            except Exception as exc:
                failed += 1
                last_err = str(exc)[:220]
            db.execute(
                text("UPDATE email_campaigns SET sent_count = :s, failed_count = :f, last_error = :e WHERE id = :id"),
                {"s": sent, "f": failed, "e": last_err, "id": campaign_id},
            )
            db.commit()
            time.sleep(1.2)

        final_status = "completed" if sent > 0 or failed == 0 else "error"
        db.execute(
            text("UPDATE email_campaigns SET status = :st, finished_at = now() WHERE id = :id"),
            {"st": final_status, "id": campaign_id},
        )
        db.commit()
    finally:
        db.close()


@router.post("/campaigns")
def create_email_campaign(body: CampaignCreateBody = Body(...), db: Session = Depends(get_db), _=Depends(require_admin)):
    acc = _get_account(db, "primary")
    if not acc or not _is_account_configured(acc):
        raise HTTPException(422, "Configura primero tu cuenta principal (alpacachino.store@gmail.com) para enviar campañas.")
    if not body.subject.strip() or not body.body_text.strip():
        raise HTTPException(400, "Asunto y contenido son obligatorios.")

    recipients = _audience_recipients(db, body.audience, body.custom_emails)
    if not recipients:
        raise HTTPException(400, "No hay destinatarios para la audiencia seleccionada.")

    row = db.execute(
        text(
            "INSERT INTO email_campaigns "
            "(name, template_kind, subject, body_text, coupon_code, audience, total_recipients, status) "
            "VALUES (:nm, :tk, :su, :bt, :cc, :au, :tot, 'running') RETURNING id"
        ),
        {
            "nm": body.name.strip()[:120] or "Campaña Alpacachino",
            "tk": body.template_kind,
            "su": body.subject.strip()[:200],
            "bt": body.body_text.strip(),
            "cc": (body.coupon_code or "").strip().upper() or None,
            "au": body.audience,
            "tot": len(recipients),
        },
    ).first()
    db.commit()
    camp_id = int(row[0])

    threading.Thread(
        target=_bg_campaign_worker,
        args=(camp_id, recipients, body.subject.strip(), body.body_text.strip(), body.coupon_code, body.cta_label),
        daemon=True,
    ).start()
    return {"ok": True, "campaign_id": camp_id, "total_recipients": len(recipients)}


@router.get("/campaigns")
def list_email_campaigns(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_email_tables(db)
    rows = db.execute(
        text(
            "SELECT id, name, template_kind, subject, coupon_code, audience, "
            "       total_recipients, sent_count, failed_count, status, last_error, created_at, finished_at "
            "FROM email_campaigns ORDER BY id DESC LIMIT 30"
        )
    ).all()
    return {
        "items": [
            {
                "id": r[0],
                "name": r[1],
                "template_kind": r[2],
                "subject": r[3],
                "coupon_code": r[4],
                "audience": r[5],
                "total_recipients": int(r[6] or 0),
                "sent_count": int(r[7] or 0),
                "failed_count": int(r[8] or 0),
                "status": r[9],
                "last_error": r[10],
                "created_at": r[11].isoformat() if r[11] else None,
                "finished_at": r[12].isoformat() if r[12] else None,
            }
            for r in rows
        ]
    }
