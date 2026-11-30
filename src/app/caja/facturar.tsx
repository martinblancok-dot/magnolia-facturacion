"use client";
// Botón "Facturar" de una venta o de un pago de cuenta corriente. Solo se muestra a Martín y Sofi.
// Nunca factura solo: abre un cuadro para poner el cliente (o dejar consumidor final) y recién ahí pide la factura.
import { useEffect, useState } from "react";
import { pesos } from "@/lib/formato";

interface Hecha { facturaId: string; numero: string; importe: number; emisor: string; ambiente: string }

export function BotonFacturar({ ventaId, ccPagoId, chico }: { ventaId?: string; ccPagoId?: string; chico?: boolean }) {
  const [abierto, setAbierto] = useState(false);
  const [doc, setDoc] = useState("");
  const [nombre, setNombre] = useState("");
  const [cond, setCond] = useState(5);
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hecha, setHecha] = useState<Hecha | null>(null);
  const [titular, setTitular] = useState<{ nombre: string | null; documento: string | null } | null>(null);
  const [buscando, setBuscando] = useState(false);
  const [aviso, setAviso] = useState<string | null>(null);
  const soloNumeros = doc.replace(/\D/g, "");
  const esCuit = soloNumeros.length === 11;
  const esDni = soloNumeros.length >= 7 && soloNumeros.length <= 8;

  // Si el pago fue por transferencia/tarjeta y Mercado Pago informa quién pagó, se ofrece facturarle a su nombre
  useEffect(() => {
    if (!abierto) return;
    let vigente = true;
    fetch(`/api/facturar?${ventaId ? `venta_id=${ventaId}` : `cc_pago_id=${ccPagoId}`}`)
      .then((r) => r.json()).then((d) => { if (vigente) setTitular(d.titular ?? null); }).catch(() => {});
    return () => { vigente = false; };
  }, [abierto, ventaId, ccPagoId]);

  // Al completar un CUIT, el nombre y la condición frente al IVA se traen del padrón de ARCA
  useEffect(() => {
    if (!abierto || !(esCuit || esDni)) return;
    let vigente = true;
    (async () => {
      setBuscando(true); setAviso(null);
      try {
        const r = await fetch(`/api/consultar-cuit?cuit=${soloNumeros}`);
        const d = await r.json().catch(() => ({}));
        if (!vigente) return;
        if (r.ok) { setNombre(d.nombre ?? ""); if (d.condicion_iva && esCuit) setCond(d.condicion_iva); }
        else setAviso(`${d.error ?? "No se pudo consultar ARCA."} Completá los datos a mano.`);
      } catch { if (vigente) setAviso("No se pudo consultar ARCA. Completá los datos a mano."); }
      if (vigente) setBuscando(false);
    })();
    return () => { vigente = false; setBuscando(false); };
  }, [abierto, esCuit, esDni, soloNumeros]);

  const facturar = async () => {
    setEnviando(true); setError(null);
    try {
      const r = await fetch("/api/facturar", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ venta_id: ventaId, cc_pago_id: ccPagoId, documento: doc, nombre, condicion_iva: esCuit ? cond : undefined }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) setError(d.error ?? "No se pudo facturar.");
      else setHecha(d as Hecha);
    } catch { setError("Sin internet no se puede facturar. Probá de nuevo cuando vuelva."); }
    setEnviando(false);
  };

  return (
    <>
      <button type="button" className={chico ? "rounded-lg border border-green-300 bg-white px-2 py-1 text-xs font-semibold" : "boton-borde flex-1 justify-center"} onClick={() => setAbierto(true)}>Facturar</button>
      {abierto && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-sm space-y-3 rounded-2xl bg-white p-4 shadow-xl">
            {hecha ? (
              <>
                <h3 className="text-lg font-semibold">✓ Factura {hecha.numero}</h3>
                <p className="text-sm">{pesos(hecha.importe)} · emitida con la cuenta de {hecha.emisor}{hecha.ambiente !== "produccion" ? " (modo prueba, sin validez)" : ""}.</p>
                <a className="boton w-full justify-center" href={`/facturas/${hecha.facturaId}/pdf`} target="_blank" rel="noreferrer">Ver / imprimir factura</a>
                <button className="boton-borde w-full justify-center" onClick={() => setAbierto(false)}>Cerrar</button>
              </>
            ) : (
              <>
                <h3 className="text-lg font-semibold">Facturar (Factura C)</h3>
                <p className="text-xs text-suave">Dejá el CUIT/DNI vacío para consumidor final. La factura lleva el detalle de lo vendido con el precio de cada producto.</p>
                <label className="block text-sm">CUIT o DNI del cliente (opcional)
                  <input className="campo mt-1" inputMode="numeric" value={doc} onChange={(e) => setDoc(e.target.value)} placeholder="Consumidor final" /></label>
                {titular && !doc && !nombre && (
                  <button type="button" className="boton-borde w-full justify-center text-left text-sm" onClick={() => { if (titular.documento) setDoc(titular.documento); else setNombre(titular.nombre ?? ""); if (titular.documento && titular.nombre) setNombre(titular.nombre); }}>
                    Facturar a nombre de quien pagó: {titular.nombre ?? "titular"}{titular.documento ? ` (${titular.documento})` : ""}
                  </button>
                )}
                {buscando && <p className="text-xs text-suave">Buscando en ARCA…</p>}
                {aviso && <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">{aviso}</p>}
                {doc.trim() !== "" && (
                  <label className="block text-sm">Nombre o razón social
                    <input className="campo mt-1" value={nombre} onChange={(e) => setNombre(e.target.value)} /></label>
                )}
                {esCuit && (
                  <label className="block text-sm">Condición frente al IVA
                    <select className="campo mt-1" value={cond} onChange={(e) => setCond(Number(e.target.value))}>
                      <option value={5}>Consumidor Final</option><option value={6}>Responsable Monotributo</option>
                      <option value={1}>IVA Responsable Inscripto</option><option value={4}>IVA Sujeto Exento</option>
                    </select></label>
                )}
                {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}
                <div className="flex gap-2">
                  <button className="boton flex-1 justify-center" disabled={enviando} onClick={facturar}>{enviando ? "Facturando…" : "Facturar"}</button>
                  <button className="boton-borde justify-center" disabled={enviando} onClick={() => { setAbierto(false); setError(null); }}>Cancelar</button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}
