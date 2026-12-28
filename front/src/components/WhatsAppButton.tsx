/**
 * Botones flotantes de Llamar y WhatsApp conectados automáticamente
 * al número configurado en la integración de WhatsApp (/api/config),
 * con respaldo en `VITE_WHATSAPP_NUMBER`.
 */

import { useLocation } from "react-router-dom";

import { useConfig } from "../api/config";
import { formatearTelefono, urlTelefono, urlWhatsApp } from "../lib/whatsapp";

export default function WhatsAppButton() {
  const { pathname } = useLocation();
  const { data: config } = useConfig();
  if (pathname.startsWith("/admin")) return null;

  const numero =
    config?.whatsapp?.phone ||
    config?.seller?.phone ||
    import.meta.env.VITE_WHATSAPP_NUMBER;
  const waUrl = urlWhatsApp(numero);
  const telUrl = urlTelefono(numero);
  const labelTel = formatearTelefono(numero);

  if (!waUrl && !telUrl) return null;

  return (
    <div className="fixed bottom-5 right-5 z-50 flex items-center gap-2.5">
      {telUrl && (
        <a
          href={telUrl}
          aria-label={`Llamar al ${labelTel ?? numero}`}
          title={`Llamar al ${labelTel ?? numero}`}
          className="flex h-12 items-center gap-2 rounded-full bg-morado px-4 text-sm font-bold text-white shadow-lg shadow-black/25 transition-transform hover:scale-105 hover:bg-morado-hondo"
        >
          <svg viewBox="0 0 24 24" className="h-5 w-5 fill-current" aria-hidden="true">
            <path d="M6.62 10.79a15.053 15.053 0 0 0 6.59 6.59l2.2-2.2a1 1 0 0 1 1.01-.24c1.12.37 2.33.57 3.58.57a1 1 0 0 1 1 1V20a1 1 0 0 1-1 1C10.07 21 3 13.93 3 5a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.46.57 3.58a1 1 0 0 1-.25 1.01l-2.2 2.2Z" />
          </svg>
          <span className="hidden sm:inline">Llamar</span>
        </a>
      )}
      {waUrl && (
        <a
          href={waUrl}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Escríbenos por WhatsApp"
          title={`Escríbenos por WhatsApp (${labelTel ?? ""})`}
          className="flex h-14 w-14 items-center justify-center rounded-full bg-[#25D366] text-white shadow-lg shadow-black/25 transition-transform hover:scale-110 focus-visible:scale-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#25D366]"
        >
          <svg viewBox="0 0 32 32" className="h-8 w-8 fill-current" aria-hidden="true">
            <path d="M16 3C9.4 3 4 8.4 4 15c0 2.1.6 4.1 1.6 5.9L4 29l8.3-1.6c1.7.9 3.6 1.3 5.7 1.3 6.6 0 12-5.4 12-12S22.6 3 16 3Zm0 21.8c-1.8 0-3.5-.5-5-1.4l-.4-.2-4.9 1 1-4.7-.3-.4A9.7 9.7 0 0 1 6.2 15c0-5.4 4.4-9.8 9.8-9.8s9.8 4.4 9.8 9.8-4.4 9.8-9.8 9.8Zm5.6-7.3c-.3-.2-1.8-.9-2.1-1-.3-.1-.5-.2-.7.1-.2.3-.8 1-.9 1.2-.2.2-.3.2-.6.1-.3-.2-1.2-.5-2.3-1.4-.9-.8-1.4-1.7-1.6-2-.2-.3 0-.5.1-.6.1-.1.3-.4.5-.6.1-.2.2-.3.3-.5 0-.2 0-.4-.1-.6-.1-.2-.7-1.7-.9-2.3-.2-.5-.4-.5-.6-.5h-.6c-.2 0-.5.1-.8.4-.3.3-1 1-1 2.4s1 2.8 1.2 3c.2.2 2 3.1 4.9 4.3.7.3 1.2.5 1.6.6.7.2 1.3.2 1.8.1.6-.1 1.8-.7 2-1.4.2-.7.2-1.3.2-1.4-.1-.2-.3-.3-.6-.4Z" />
          </svg>
        </a>
      )}
    </div>
  );
}
