import { isAxiosError } from "axios";

/** Mensaje legible a partir de un error de la API (FastAPI devuelve `detail`). */
export function mensajeError(err: unknown, porDefecto: string): string {
  if (isAxiosError(err)) {
    const detail = err.response?.data?.detail;
    if (typeof detail === "string") return detail;
    if (Array.isArray(detail) && detail[0]?.msg) {
      return String(detail[0].msg).replace(/^Value error, /, "");
    }
  }
  return porDefecto;
}

export interface Categoria {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  is_active: boolean;
}

export interface CanalEstadoProducto {
  status: string;
  url?: string | null;
  note?: string | null;
  published_at?: string | null;
  clicks?: number;
  saves?: number;
  shares?: number;
  metrics_updated_at?: string | null;
}

export interface ResumenProductosAdmin {
  total_active: number;
  on_facebook: number;
  queued_facebook: number;
  not_on_facebook: number;
  on_instagram: number;
  store_total_amount?: number;
  marketplace_total_amount?: number;
  instagram_total_amount?: number;
  total_fb_clicks?: number;
  total_fb_saves?: number;
  total_fb_shares?: number;
  fb_urls_linked?: number;
  metrics_updated_at?: string | null;
}

export interface TomoLote {
  id?: number;
  volume_label: string;
  publisher?: string | null;
  language?: string | null;
  unit_price: number;
  condition: string;
  details: string | null;
  is_sold: boolean;
  mark_x: number | null;
  mark_y: number | null;
  mark_size: number;
  position?: number;
  ref_price?: number | null;
  ref_url?: string | null;
  ref_source?: string | null;
  photo_index?: number;
}

export interface SeriesInfo {
  synopsis?: string | null;
  genres?: string | null;
  total_volumes?: number | null;
  series_status?: string | null;
  edition_region?: string | null;
  whakoom_url?: string | null;
  listadomanga_url?: string | null;
  comics_db_url?: string | null;
  anilist_url?: string | null;
  custom_info_url?: string | null;
  source?: string | null;
  include_ref_price_in_desc?: boolean;
  include_series_info_in_desc?: boolean;
}

export interface ProductoAdmin {
  id: string;
  sku: string;
  title: string;
  author: string | null;
  publisher: string | null;
  isbn: string | null;
  description: string | null;
  price: string | number;
  cover_url: string | null;
  original_cover_url?: string | null;
  extra_images?: string[];
  original_extra_images?: string[];
  lot_items?: TomoLote[];
  channels?: Record<string, CanalEstadoProducto>;
  ref_total_price?: number | null;
  savings_amount?: number | null;
  savings_percent?: number | null;
  ref_url?: string | null;
  ref_volumes_count?: number;
  series_info?: SeriesInfo | null;
  category_id: string | null;
  category: Categoria | null;
  inventory_quantity: number;
  inventory_reserved: number;
  available_stock: number;
  is_active: boolean;
  sell_separately?: boolean;
  sale_mode?: SaleMode;
}

export type SaleMode = "separable" | "lot_only" | "single_volume";

export interface Pagina<T> {
  items: T[];
  total: number;
  page: number;
  size: number;
  summary?: ResumenProductosAdmin | null;
}
