"""Product and Category schemas."""

from pydantic import BaseModel, Field, ConfigDict, computed_field
from typing import Literal, Optional

SaleModeLiteral = Literal["separable", "lot_only", "single_volume"]
from decimal import Decimal
from datetime import datetime
import uuid


class CategoryCreate(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    description: Optional[str] = None


class CategoryOut(BaseModel):
    id: uuid.UUID
    name: str
    slug: str
    description: Optional[str]
    is_active: bool

    model_config = ConfigDict(from_attributes=True)


class CategoryUpdate(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=80)
    description: Optional[str] = None
    is_active: Optional[bool] = None


class LotItemIn(BaseModel):
    volume_label: str = Field(min_length=1, max_length=80)
    publisher: Optional[str] = Field(default=None, max_length=120)
    language: str = Field(default="Español", max_length=30)
    unit_price: Decimal = Field(default=Decimal("0"), ge=0)
    condition: str = Field(default="Buen estado", max_length=40)
    details: Optional[str] = Field(default=None, max_length=300)
    is_sold: bool = False
    mark_x: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    mark_y: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    mark_size: float = Field(default=0.14, ge=0.04, le=0.45)
    ref_price: Optional[Decimal] = Field(default=None, ge=0)
    ref_url: Optional[str] = Field(default=None, max_length=600)
    ref_source: Optional[str] = Field(default="buscalibre", max_length=40)
    photo_index: int = Field(default=0, ge=0, le=9)


class LotItemOut(LotItemIn):
    id: Optional[int] = None
    position: int = 0


class SeriesInfoIn(BaseModel):
    synopsis: Optional[str] = Field(default=None, max_length=2000)
    genres: Optional[str] = Field(default=None, max_length=300)
    total_volumes: Optional[int] = Field(default=None, ge=1, le=500)
    series_status: Optional[str] = Field(default=None, max_length=60)
    edition_region: Optional[str] = Field(default=None, max_length=60)
    whakoom_url: Optional[str] = Field(default=None, max_length=600)
    listadomanga_url: Optional[str] = Field(default=None, max_length=600)
    comics_db_url: Optional[str] = Field(default=None, max_length=600)
    anilist_url: Optional[str] = Field(default=None, max_length=600)
    custom_info_url: Optional[str] = Field(default=None, max_length=600)
    source: Optional[str] = Field(default="manual", max_length=20)
    include_ref_price_in_desc: bool = True
    include_series_info_in_desc: bool = True


class SeriesInfoOut(SeriesInfoIn):
    pass


class ProductCreate(BaseModel):
    sku: str = Field(min_length=1, max_length=40)
    title: str = Field(min_length=1, max_length=200)
    author: Optional[str] = Field(default=None, max_length=120)
    publisher: Optional[str] = Field(default=None, max_length=120)
    isbn: Optional[str] = Field(default=None, max_length=20)
    description: Optional[str] = None
    price: Decimal = Field(ge=0)
    cover_url: Optional[str] = Field(default=None, max_length=500)
    category_id: Optional[uuid.UUID] = None
    stock: int = Field(default=0, ge=0)
    extra_images: list[str] = Field(default_factory=list)
    lot_items: list[LotItemIn] = Field(default_factory=list)
    series_info: Optional[SeriesInfoIn] = None
    publish_facebook: bool = False
    publish_instagram: bool = False
    publish_yapo: bool = False
    publish_pulga: bool = False
    absorb_product_ids: list[str] = Field(default_factory=list)
    sell_separately: bool = True
    sale_mode: Optional[SaleModeLiteral] = None


class ProductUpdate(BaseModel):
    title: Optional[str] = Field(default=None, max_length=200)
    author: Optional[str] = Field(default=None, max_length=120)
    publisher: Optional[str] = Field(default=None, max_length=120)
    isbn: Optional[str] = Field(default=None, max_length=20)
    description: Optional[str] = None
    price: Optional[Decimal] = Field(default=None, ge=0)
    cover_url: Optional[str] = Field(default=None, max_length=500)
    category_id: Optional[uuid.UUID] = None
    is_active: Optional[bool] = None
    sell_separately: Optional[bool] = None
    sale_mode: Optional[SaleModeLiteral] = None
    extra_images: Optional[list[str]] = None
    lot_items: Optional[list[LotItemIn]] = None
    series_info: Optional[SeriesInfoIn] = None
    render_sold_marks: bool = True
    sync_facebook: bool = True
    sync_instagram: bool = True
    sync_yapo: bool = True
    sync_pulga: bool = True
    sync_amazon: bool = True
    absorb_product_ids: list[str] = Field(default_factory=list)


class ProductOut(BaseModel):
    id: uuid.UUID
    sku: str
    title: str
    author: Optional[str]
    publisher: Optional[str]
    isbn: Optional[str]
    description: Optional[str]
    price: Decimal
    cover_url: Optional[str]
    original_cover_url: Optional[str] = None
    category_id: Optional[uuid.UUID]
    category: Optional[CategoryOut]
    inventory_quantity: int = 0
    inventory_reserved: int = 0
    rating_avg: Optional[float] = None
    reviews_count: int = 0
    extra_images: list[str] = Field(default_factory=list)
    original_extra_images: list[str] = Field(default_factory=list)
    lot_items: list[LotItemOut] = Field(default_factory=list)
    channels: dict[str, dict] = Field(default_factory=dict)
    ref_total_price: Optional[int] = None
    savings_amount: Optional[int] = None
    savings_percent: Optional[int] = None
    ref_url: Optional[str] = None
    ref_volumes_count: int = 0
    series_info: Optional[SeriesInfoOut] = None
    is_active: bool
    sell_separately: bool = True
    sale_mode: SaleModeLiteral = "separable"
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)

    @computed_field  # type: ignore[prop-decorator]
    @property
    def available_stock(self) -> int:
        """Stock realmente comprable: ``quantity`` ya excluye lo reservado."""
        return max(self.inventory_quantity, 0)


class ProductPage(BaseModel):
    items: list[ProductOut]
    total: int
    page: int
    size: int
    summary: Optional[dict] = None