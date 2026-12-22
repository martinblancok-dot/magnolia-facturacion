"use client";
import { useState } from "react";

export function AccionesPedido({ texto }: { texto: string }) {
  const [copiado, setCopiado] = useState(false);
  return (
    <div className="flex gap-2 text-sm">
      <button className="boton-borde !py-1" onClick={async () => { try { await navigator.clipboard.writeText(texto); setCopiado(true); setTimeout(() => setCopiado(false), 2000); } catch {} }}>
        {copiado ? "¡Copiado!" : "Copiar pedido"}
      </button>
      <a className="boton-borde !py-1" target="_blank" rel="noreferrer" href={`https://wa.me/?text=${encodeURIComponent(texto)}`}>WhatsApp</a>
    </div>
  );
}
