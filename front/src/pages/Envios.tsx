import CotizadorBlueExpress from "../components/CotizadorBlueExpress";

export default function Envios() {
  return (
    <div className="contenedor py-10 space-y-6">
      <div className="space-y-2 max-w-3xl">
        <p className="text-sm font-bold uppercase tracking-wide text-[#1877F2]">
          Blue Express · Todo Chile
        </p>
        <h1 className="font-display text-3xl font-extrabold sm:text-4xl">
          Cotizador de envíos Blue Express
        </h1>
        <p className="text-sm sm:text-base text-tinta-suave leading-relaxed">
          Calcula al instante cuánto sale el despacho de tus mangas o cómics desde Santiago hacia tu comuna, eligiendo entre <b>retiro en Punto Blue Express / Copec</b> o <b>entrega a domicilio</b>. Usa los mismos datos que pide Blue Express para dejar tu cotización lista o enviárnosla por WhatsApp.
        </p>
      </div>

      <CotizadorBlueExpress modo="cliente" />
    </div>
  );
}
