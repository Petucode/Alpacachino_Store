import { useState } from "react";

import CotizadorBlueExpress from "../components/CotizadorBlueExpress";
import CotizadorStarken from "../components/CotizadorStarken";
import CotizadorExpress from "../components/CotizadorExpress";

type Courier = "bluex" | "starken" | "express";

export default function Envios() {
  const [courier, setCourier] = useState<Courier>("bluex");

  return (
    <div className="contenedor py-10 space-y-6">
      <div className="space-y-2 max-w-3xl">
        <p
          className={`text-sm font-bold uppercase tracking-wide ${
            courier === "bluex"
              ? "text-[#1877F2]"
              : courier === "starken"
              ? "text-[#00843D]"
              : "text-[#EA044E]"
          }`}
        >
          {courier === "bluex"
            ? "Blue Express · Todo Chile"
            : courier === "starken"
            ? "Starken · Todo Chile"
            : "Envíos Express Hoy · Santiago y zonas urbanas"}
        </p>
        <h1 className="font-display text-3xl font-extrabold sm:text-4xl">
          {courier === "bluex"
            ? "Cotizador de envíos Blue Express"
            : courier === "starken"
            ? "Cotizador de envíos Starken"
            : "Comparador Uber · PedidosYa · Rappi Envíos"}
        </h1>
        <p className="text-sm sm:text-base text-tinta-suave leading-relaxed">
          {courier === "bluex" ? (
            <>
              Calcula al instante cuánto sale el despacho de tus mangas o cómics desde Santiago hacia tu comuna, eligiendo entre <b>retiro en Punto Blue Express / Copec</b> o <b>entrega a domicilio</b>. Usa los mismos datos que pide Blue Express para dejar tu cotización lista o enviárnosla por WhatsApp.
            </>
          ) : courier === "starken" ? (
            <>
              Calcula el despacho por <b>Starken</b> (Tarifa Simple XS a XL) desde Santiago a todo Chile, eligiendo <b>retiro en Agencia / Sucursal Starken</b> o <b>entrega a domicilio</b>, en modalidad <b>Por Pagar</b> o <b>Pagado en origen</b>.
            </>
          ) : (
            <>
              Compara en segundos cuánto sale recibir tus mangas o cómics hoy mismo con <b>Uber Envíos</b>, <b>PedidosYa Envíos</b> o <b>Rappi Envíos</b>, revisando los límites de peso, tamaño y cobertura de cada app.
            </>
          )}
        </p>
      </div>

      {/* Selector de transportista */}
      <div className="inline-flex flex-wrap rounded-2xl border border-humo bg-superficie p-1.5 gap-1.5 shadow-sm">
        <button
          type="button"
          onClick={() => setCourier("bluex")}
          className={`rounded-xl px-4 py-2.5 text-sm font-bold transition-all ${
            courier === "bluex"
              ? "bg-[#1877F2] text-white shadow-sm"
              : "text-tinta-suave hover:text-tinta"
          }`}
        >
          🔵 Blue Express
        </button>
        <button
          type="button"
          onClick={() => setCourier("starken")}
          className={`rounded-xl px-4 py-2.5 text-sm font-bold transition-all ${
            courier === "starken"
              ? "bg-[#00843D] text-white shadow-sm"
              : "text-tinta-suave hover:text-tinta"
          }`}
        >
          🟢 Starken
        </button>
        <button
          type="button"
          onClick={() => setCourier("express")}
          className={`rounded-xl px-4 py-2.5 text-sm font-bold transition-all ${
            courier === "express"
              ? "bg-[#EA044E] text-white shadow-sm"
              : "text-tinta-suave hover:text-tinta"
          }`}
        >
          🛵 Express Hoy (Uber · PeYa · Rappi)
        </button>
      </div>

      {courier === "bluex" ? (
        <CotizadorBlueExpress modo="cliente" />
      ) : courier === "starken" ? (
        <CotizadorStarken modo="cliente" />
      ) : (
        <CotizadorExpress modo="cliente" />
      )}
    </div>
  );
}
