"""
Servicio de redes sociales — AlpacachinoStore.

Encapsula todas las llamadas a la Meta Graph API (Facebook e Instagram).
Cada función recibe las credenciales directamente para no depender del
contexto de request; así se puede usar también desde tareas background.
"""

from __future__ import annotations

import httpx
from typing import Any

GRAPH_BASE = "https://graph.facebook.com/v21.0"
TIMEOUT = 15.0  # segundos


def _get(url: str, params: dict) -> dict[str, Any]:
    with httpx.Client(timeout=TIMEOUT) as client:
        r = client.get(url, params=params)
    data = r.json()
    if "error" in data:
        raise ValueError(data["error"].get("message", "Error desconocido de Meta"))
    return data


def _post(url: str, data: dict) -> dict[str, Any]:
    with httpx.Client(timeout=TIMEOUT) as client:
        r = client.post(url, data=data)
    result = r.json()
    if "error" in result:
        raise ValueError(result["error"].get("message", "Error desconocido de Meta"))
    return result


def fb_verify_token(access_token: str) -> dict[str, Any]:
    me = _get(f"{GRAPH_BASE}/me", {"fields": "id,name", "access_token": access_token})
    permissions = _get(f"{GRAPH_BASE}/me/permissions", {"access_token": access_token})
    granted = [
        p["permission"]
        for p in permissions.get("data", [])
        if p.get("status") == "granted"
    ]
    return {"id": me.get("id"), "name": me.get("name"), "granted_permissions": granted}


def fb_get_page_info(page_id: str, access_token: str) -> dict[str, Any]:
    return _get(f"{GRAPH_BASE}/{page_id}", {
        "fields": "id,name,fan_count,followers_count,category",
        "access_token": access_token,
    })


def fb_get_page_insights(page_id: str, access_token: str) -> list[dict]:
    metrics = "page_impressions,page_reach,page_engaged_users,page_post_engagements"
    data = _get(f"{GRAPH_BASE}/{page_id}/insights", {
        "metric": metrics,
        "period": "day",
        "access_token": access_token,
    })
    return data.get("data", [])


def fb_get_recent_posts(page_id: str, access_token: str, limit: int = 5) -> list[dict]:
    data = _get(f"{GRAPH_BASE}/{page_id}/posts", {
        "fields": "id,message,created_time,full_picture,permalink_url",
        "limit": limit,
        "access_token": access_token,
    })
    return data.get("data", [])


def fb_create_post(
    page_id: str,
    access_token: str,
    message: str,
    link: str | None = None,
    image_url: str | None = None,
) -> dict[str, Any]:
    if image_url:
        return _post(f"{GRAPH_BASE}/{page_id}/photos", {
            "url": image_url,
            "caption": message,
            "access_token": access_token,
        })
    payload: dict[str, Any] = {"message": message, "access_token": access_token}
    if link:
        payload["link"] = link
    return _post(f"{GRAPH_BASE}/{page_id}/feed", payload)


def ig_get_account_info(ig_account_id: str, access_token: str) -> dict[str, Any]:
    return _get(f"{GRAPH_BASE}/{ig_account_id}", {
        "fields": "id,name,username,biography,followers_count,media_count,profile_picture_url,website",
        "access_token": access_token,
    })


def ig_get_insights(ig_account_id: str, access_token: str) -> dict[str, Any]:
    metrics = "reach,impressions,profile_views,accounts_engaged"
    data = _get(f"{GRAPH_BASE}/{ig_account_id}/insights", {
        "metric": metrics,
        "period": "days_28",
        "metric_type": "total_value",
        "access_token": access_token,
    })
    result: dict[str, Any] = {}
    for item in data.get("data", []):
        result[item["name"]] = item.get("total_value", {}).get("value", 0)
    return result


def ig_get_recent_media(ig_account_id: str, access_token: str, limit: int = 6) -> list[dict]:
    data = _get(f"{GRAPH_BASE}/{ig_account_id}/media", {
        "fields": "id,caption,media_type,media_url,thumbnail_url,permalink,timestamp,like_count,comments_count",
        "limit": limit,
        "access_token": access_token,
    })
    return data.get("data", [])


def ig_create_post(
    ig_account_id: str,
    access_token: str,
    image_url: str,
    caption: str,
) -> dict[str, Any]:
    container = _post(f"{GRAPH_BASE}/{ig_account_id}/media", {
        "image_url": image_url,
        "caption": caption,
        "access_token": access_token,
    })
    container_id = container.get("id")
    if not container_id:
        raise ValueError("No se pudo crear el contenedor de medios en Instagram")
    return _post(f"{GRAPH_BASE}/{ig_account_id}/media_publish", {
        "creation_id": container_id,
        "access_token": access_token,
    })
