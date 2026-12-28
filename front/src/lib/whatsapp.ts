/**
 * Enlace al chat de WhatsApp de la tienda.
 *
 * El número NO va escrito en el código: se lee de `VITE_WHATSAPP_NUMBER`
 * (en Vercel: Settings → Environment Variables). Si falta o no parece un
 * número, el botón flotante simplemente no se muestra.
 */

/**
 * Mensaje con el que se abre el chat. Sin emojis a propósito: `wa.me` convierte
 * cualquier emoji de la URL en el símbolo roto «�» (los acentos y la ñ sí pasan).
 */
export const MENSAJE_WHATSAPP = "Hola, vengo desde la tienda web";

/**
 * Deja solo los dígitos (formato internacional, sin «+»). Devuelve `null` si
 * no parece un número de teléfono: entre 8 y 15 dígitos, como el formato E.164.
 */
export function normalizarNumero(valor: string | undefined): string | null {
  const digitos = (valor ?? "").replace(/\D/g, "");
  return digitos.length >= 8 && digitos.length <= 15 ? digitos : null;
}

/** URL `wa.me` con el mensaje ya codificado, o `null` si el número no es válido. */
export function urlWhatsApp(
  numero: string | undefined,
  mensaje: string = MENSAJE_WHATSAPP,
): string | null {
  const limpio = normalizarNumero(numero);
  return limpio ? `https://wa.me/${limpio}?text=${encodeURIComponent(mensaje)}` : null;
}

/** URL `tel:+...` para llamar directamente al número de WhatsApp / tienda. */
export function urlTelefono(numero: string | undefined): string | null {
  const limpio = normalizarNumero(numero);
  return limpio ? `tel:+${limpio}` : null;
}

/** Formatea un número internacional (ej: 56912345678 -> +56 9 1234 5678). */
export function formatearTelefono(numero: string | undefined): string | null {
  const limpio = normalizarNumero(numero);
  if (!limpio) return null;
  if (limpio.startsWith("56") && limpio.length === 11) {
    return `+56 ${limpio.slice(2, 3)} ${limpio.slice(3, 7)} ${limpio.slice(7)}`;
  }
  return `+${limpio}`;
}

/** URL del botón flotante; `null` si `VITE_WHATSAPP_NUMBER` no está definida o no es válida. */
export const urlBotonWhatsApp = urlWhatsApp(import.meta.env.VITE_WHATSAPP_NUMBER);
