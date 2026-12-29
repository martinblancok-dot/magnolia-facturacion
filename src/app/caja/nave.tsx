"use client";
// Cobro con el QR de Nave desde la caja: carga el monto en el QR del mostrador y espera a que el cliente pague.
// La venta se registra recién cuando el servidor confirmó el pago con Nave.
import { useCallback, useEffect, useRef, useState } from "react";
import { pesos } from "@/lib/formato";

export type MedioNave = "debito" | "credito" | "cuotas";
/** Cobro de Nave en curso de una venta (se guarda con la venta abierta por si se recarga la página). */
export interface NaveEnCurso { cobroId: string; medio: MedioNave; monto: number; difId?: string | null }

interface Cobro {
  id: string; venta_id: string; estado: string; monto: number; expira_en: string; medio_elegido: MedioNave;
  metodo: string | null; cuotas: number | null; billetera: string | null; pagador: string | null;
  aviso: string | null; resolucion: string | null; motivo: string | null; medio_real: MedioNave | null;
}

const NOMBRE: Record<MedioNave, string> = { debito: "débito", credito: "crédito en un pago", cuotas: "crédito en cuotas" };
const metodoTexto = (c: Cobro) =>
  c.metodo === "dinero_en_cuenta" ? "dinero en cuenta" : c.metodo === "debito" ? "débito" : c.metodo === "credito" ? ((c.cuotas ?? 1) > 1 ? `crédito en ${c.cuotas} cuotas` : "crédito en un pago") : "";

async function pedir(url: string, init?: RequestInit): Promise<Cobro> {
  const r = await fetch(url, { ...init, headers: { "Content-Type": "application/json" }, cache: "no-store" });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error ?? "No hubo respuesta del servidor.");
  return d as Cobro;
}

export function CobroNave({ ventaId, medio, monto, montoLista, prueba, terminal, turnoId, soyDuenio, enCurso, onGuardar, onAprobado, onCerrar }: {
  ventaId: string; medio: MedioNave; monto: number; /** total a precio de lista (para cobrar la diferencia si pagó en cuotas) */ montoLista: number;
  prueba: boolean; terminal: string; turnoId: string | null; soyDuenio: boolean;
  enCurso: NaveEnCurso | null; onGuardar: (x: NaveEnCurso | null) => void;
  /** El pago entró: registrar la venta con este medio. */ onAprobado: (medioFinal: MedioNave, detalle: string) => void;
  onCerrar: () => void;
}) {
  const [cobro, setCobro] = useState<Cobro | null>(null);
  const [dif, setDif] = useState<Cobro | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [confirmarDevolver, setConfirmarDevolver] = useState(false);
  const [ahora, setAhora] = useState(() => Date.now());
  const terminado = useRef(false);
  const cb = useRef({ onAprobado, onGuardar });
  useEffect(() => { cb.current = { onAprobado, onGuardar }; });

  const terminar = useCallback((medioFinal: MedioNave, detalle: string) => {
    if (terminado.current) return;
    terminado.current = true;
    cb.current.onGuardar(null);
    cb.current.onAprobado(medioFinal, detalle);
  }, []);

  const cargar = useCallback(async () => {
    setOcupado(true); setError(null); setConfirmarDevolver(false);
    try {
      const c = await pedir("/api/nave/cobro", { method: "POST", body: JSON.stringify({ venta_id: ventaId, medio, monto, prueba, terminal, turno_id: turnoId }) });
      setCobro(c); setDif(null);
      cb.current.onGuardar({ cobroId: c.id, medio, monto });
    } catch (e) { setError((e as Error).message); }
    finally { setOcupado(false); }
  }, [ventaId, medio, monto, prueba, terminal, turnoId]);

  // Al abrir: retoma el cobro que quedó en curso (si se recargó la página) o carga uno nuevo
  const iniciado = useRef(false);
  useEffect(() => {
    if (iniciado.current) return;
    iniciado.current = true;
    if (enCurso?.cobroId) {
      (async () => {
        try {
          const c = await pedir(`/api/nave/cobro/${enCurso.cobroId}`);
          setCobro(c);
          if (enCurso.difId) setDif(await pedir(`/api/nave/cobro/${enCurso.difId}`));
        } catch (e) { setError((e as Error).message); }
      })();
      // eslint-disable-next-line react-hooks/set-state-in-effect -- al abrir se pide el cobro a Nave (sistema externo)
    } else cargar();
  }, [enCurso, cargar]);

  // Mientras se espera el pago, se consulta cada 2,5 segundos
  const esperando = (cobro?.estado === "pendiente" && !dif) || dif?.estado === "pendiente";
  useEffect(() => {
    if (!esperando) return;
    const id = dif?.estado === "pendiente" ? dif.id : cobro!.id;
    let vigente = true;
    const t = setInterval(async () => {
      try {
        const c = await pedir(`/api/nave/cobro/${id}`);
        if (!vigente) return;
        if (dif && c.id === dif.id) setDif(c); else setCobro(c);
      } catch { /* sin conexión un momento: se reintenta */ }
      setAhora(Date.now());
    }, 2500);
    const reloj = setInterval(() => setAhora(Date.now()), 1000);
    return () => { vigente = false; clearInterval(t); clearInterval(reloj); };
  }, [esperando, cobro, dif]);

  // Pago aprobado sin problemas (o diferencia cobrada, o aceptado por un dueño): se registra la venta
  useEffect(() => {
    if (!cobro || cobro.estado !== "aprobado") return;
    const como = `${metodoTexto(cobro)}${cobro.billetera ? ` (${cobro.billetera})` : ""}`;
    if (!cobro.aviso) terminar(cobro.medio_real ?? medio, `Nave QR · ${como}`);
    else if (cobro.resolucion === "aceptado") terminar(medio, `Nave QR · ${como} · aceptado sin cobrar la diferencia`);
    else if (dif?.estado === "aprobado") terminar("cuotas", `Nave QR · ${como} + diferencia ${pesos(dif.monto)}`);
  }, [cobro, dif, medio, terminar]);

  const cancelar = async (id: string) => {
    setOcupado(true); setError(null);
    try {
      const c = await pedir(`/api/nave/cobro/${id}`, { method: "DELETE" });
      if (dif && c.id === dif.id) {
        setDif(c.estado === "aprobado" ? c : null);
        if (c.estado !== "aprobado") cb.current.onGuardar({ cobroId: cobro!.id, medio, monto, difId: null });
      } else setCobro(c);
    } catch (e) { setError((e as Error).message); }
    finally { setOcupado(false); }
  };

  const simular = async (id: string) => {
    setOcupado(true); setError(null);
    try {
      const c = await pedir(`/api/nave/cobro/${id}/simular`, { method: "POST" });
      if (dif && c.id === dif.id) setDif(c); else setCobro(c);
    } catch (e) { setError((e as Error).message); }
    finally { setOcupado(false); }
  };

  const cobrarDiferencia = async () => {
    if (!cobro) return;
    setOcupado(true); setError(null);
    try {
      const d = await pedir("/api/nave/cobro", { method: "POST", body: JSON.stringify({ venta_id: ventaId, medio: "cuotas", monto: Math.round((montoLista - cobro.monto) * 100) / 100, prueba, terminal, turno_id: turnoId, diferencia_de: cobro.id }) });
      setDif(d);
      cb.current.onGuardar({ cobroId: cobro.id, medio, monto, difId: d.id });
    } catch (e) { setError((e as Error).message); }
    finally { setOcupado(false); }
  };

  const resolver = async (accion: "aceptar" | "devolver") => {
    if (!cobro) return;
    setOcupado(true); setError(null);
    try {
      const c = await pedir(`/api/nave/cobro/${cobro.id}/resolver`, { method: "POST", body: JSON.stringify({ accion }) });
      setCobro(c);
      if (accion === "devolver") cb.current.onGuardar(null);
    } catch (e) { setError((e as Error).message); }
    finally { setOcupado(false); setConfirmarDevolver(false); }
  };

  const segs = (c: Cobro) => Math.max(0, Math.round((Date.parse(c.expira_en) - ahora) / 1000));
  const reloj = (c: Cobro) => `${Math.floor(segs(c) / 60)}:${String(segs(c) % 60).padStart(2, "0")}`;
  const diferencia = cobro ? Math.round((montoLista - cobro.monto) * 100) / 100 : 0;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-3 sm:items-center" role="dialog" aria-modal="true" aria-labelledby="nave-titulo">
      <div className="w-full max-w-md space-y-4 rounded-2xl bg-white p-5 shadow-xl">
        <div className="flex items-baseline justify-between gap-3">
          <h2 id="nave-titulo" className="text-lg font-semibold">Cobro con QR Nave</h2>
          {prueba && <span className="rounded bg-orange-500 px-2 py-0.5 text-xs font-bold uppercase text-white">Prueba</span>}
        </div>

        {!cobro && !error && <p className="text-sm text-suave">Cargando el monto en el QR…</p>}

        {cobro?.estado === "pendiente" && (
          <div className="space-y-3 text-center">
            <p className="text-3xl font-semibold tabular-nums">{pesos(cobro.monto)}</p>
            <p className="text-base">El cliente ya puede escanear <b>el QR del mostrador</b>.</p>
            <p className="text-sm text-suave">Elegido: {NOMBRE[cobro.medio_elegido]} · vence en <span className="tabular-nums">{reloj(cobro)}</span></p>
            {cobro.motivo && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">{cobro.motivo}. Puede intentar de nuevo con otra tarjeta o app.</p>}
            <div className="flex justify-center"><span className="h-3 w-3 animate-pulse rounded-full bg-marca" aria-hidden /></div>
            <button className="boton-borde w-full justify-center" disabled={ocupado} onClick={() => cancelar(cobro.id)}>Cancelar cobro</button>
            {prueba && <button className="w-full rounded-xl bg-orange-100 px-3 py-2 text-sm font-semibold text-orange-900" disabled={ocupado} onClick={() => simular(cobro.id)}>Simular que el cliente pagó (solo prueba)</button>}
          </div>
        )}

        {cobro && ["vencido", "rechazado", "cancelado", "error"].includes(cobro.estado) && (
          <div className="space-y-3">
            <p className="rounded-xl bg-red-50 px-3 py-2 text-red-800">
              {cobro.estado === "vencido" ? "Se venció el tiempo y no se pagó." : cobro.estado === "rechazado" ? `El pago fue rechazado${cobro.motivo ? `: ${cobro.motivo.replace(/^Rechazado: /, "")}` : ""}.` : cobro.estado === "cancelado" ? "Cobro cancelado: el QR ya no tiene el monto." : "No se pudo cargar el cobro."}
            </p>
            <div className="flex gap-2">
              <button className="boton flex-1 justify-center" disabled={ocupado} onClick={cargar}>Volver a cargar el cobro</button>
              <button className="boton-borde flex-1 justify-center" onClick={() => { cb.current.onGuardar(null); onCerrar(); }}>Cobrar con otro medio</button>
            </div>
          </div>
        )}

        {cobro?.estado === "aprobado" && cobro.aviso && (!cobro.resolucion || cobro.resolucion === "diferencia") && !dif && (
          <div className="space-y-3">
            <p className="rounded-xl bg-amber-50 px-3 py-2 text-amber-900">
              ⚠ <b>Pagó {pesos(cobro.monto)} con {metodoTexto(cobro)}</b>{cobro.pagador ? ` (${cobro.pagador})` : ""}. Correspondía precio de lista: faltan <b>{pesos(diferencia)}</b>.
            </p>
            <button className="boton w-full justify-center" disabled={ocupado || diferencia <= 0} onClick={cobrarDiferencia}>Cobrar la diferencia ({pesos(diferencia)}) con el QR</button>
            {soyDuenio && <button className="boton-borde w-full justify-center" disabled={ocupado} onClick={() => resolver("aceptar")}>Aceptarlo igual (sin cobrar la diferencia)</button>}
            {!confirmarDevolver
              ? <button className="w-full text-sm text-red-700 underline" disabled={ocupado} onClick={() => setConfirmarDevolver(true)}>Devolverle el pago al cliente</button>
              : <div className="space-y-2 rounded-xl border border-red-200 p-3 text-sm">
                  <p>Se le devuelven <b>{pesos(cobro.monto)}</b> al cliente y la venta no se registra. ¿Seguro?</p>
                  <div className="flex gap-2">
                    <button className="flex-1 rounded-xl bg-red-700 px-3 py-2 font-semibold text-white" disabled={ocupado} onClick={() => resolver("devolver")}>Sí, devolver</button>
                    <button className="boton-borde flex-1 justify-center" onClick={() => setConfirmarDevolver(false)}>No</button>
                  </div>
                </div>}
          </div>
        )}

        {dif?.estado === "pendiente" && (
          <div className="space-y-3 text-center">
            <p className="text-sm text-suave">Diferencia por pagar en cuotas</p>
            <p className="text-3xl font-semibold tabular-nums">{pesos(dif.monto)}</p>
            <p>Que vuelva a escanear el QR del mostrador. Vence en <span className="tabular-nums">{reloj(dif)}</span></p>
            {dif.motivo && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">{dif.motivo}</p>}
            <button className="boton-borde w-full justify-center" disabled={ocupado} onClick={() => cancelar(dif.id)}>Cancelar la diferencia</button>
            {prueba && <button className="w-full rounded-xl bg-orange-100 px-3 py-2 text-sm font-semibold text-orange-900" disabled={ocupado} onClick={() => simular(dif.id)}>Simular que pagó la diferencia (solo prueba)</button>}
          </div>
        )}
        {dif && ["vencido", "rechazado", "cancelado", "error"].includes(dif.estado) && (
          <div className="space-y-2">
            <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-800">La diferencia no se pagó.</p>
            <button className="boton w-full justify-center" disabled={ocupado} onClick={() => { setDif(null); cb.current.onGuardar({ cobroId: cobro!.id, medio, monto }); }}>Volver a las opciones</button>
          </div>
        )}

        {cobro?.estado === "devuelto" && (
          <div className="space-y-3">
            <p className="rounded-xl bg-green-50 px-3 py-2 text-green-900">Se le devolvió el pago al cliente. La venta sigue abierta: podés cobrarla de nuevo.</p>
            <button className="boton w-full justify-center" onClick={onCerrar}>Volver a la venta</button>
          </div>
        )}

        {error && <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}
        {error && !cobro && <button className="boton-borde w-full justify-center" onClick={() => { cb.current.onGuardar(null); onCerrar(); }}>Cerrar</button>}
      </div>
    </div>
  );
}
