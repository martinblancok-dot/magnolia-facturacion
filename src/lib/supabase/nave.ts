// Cobros de Nave del lado del servidor: crear, seguir, cancelar, devolver y recibir los avisos de Nave.
// Regla de oro: un cobro solo pasa a "aprobado" después de consultar el pago a Nave con nuestras credenciales
// y comprobar que es nuestro (mismo id externo, mismo QR y mismo monto). Nunca por lo que diga un aviso.
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  avisoMedio, cancelarIntencion, configNave, consultarIntencion, consultarPago, crearCobroQR, devolverPago, DURACION_COBRO, idNaveValido, medioReal,
  type AmbienteNave, type ConfigNave, type MedioNave, type PagoNave,
} from "../nave";

export interface CobroNave {
  id: string; venta_id: string; ambiente: AmbienteNave; monto: number; medio_elegido: MedioNave; estado: string;
  payment_request_id: string | null; payment_id: string | null; expira_en: string;
  metodo: string | null; cuotas: number | null; billetera: string | null;
  pagador_doc_tipo: string | null; pagador_doc_nro: string | null; pagador_nombre: string | null;
  aviso: string | null; resolucion: string | null; motivo: string | null; creado_en: string; actualizado_en: string;
}

/** La caja de prueba usa el sandbox de Nave; la caja real, producción. Nunca se mezclan. */
export const ambienteDe = (prueba: boolean): AmbienteNave => (prueba ? "sandbox" : "produccion");

export function config(amb: AmbienteNave): ConfigNave {
  const c = configNave(amb);
  if (!c) throw new Error(amb === "sandbox" ? "Faltan las credenciales de prueba de Nave." : "Todavía no están las credenciales reales de Nave.");
  return c;
}

const ahora = () => new Date().toISOString();
const mismoMonto = (a: number | null, b: number) => a !== null && Math.abs(a - b) < 0.011;

/** Lo que ve la caja de un cobro (sin datos internos). */
export function paraCaja(c: CobroNave) {
  const pago = c.metodo ? { metodo: c.metodo, cuotas: c.cuotas } : null;
  return {
    id: c.id, venta_id: c.venta_id, estado: c.estado, monto: Number(c.monto), expira_en: c.expira_en, medio_elegido: c.medio_elegido,
    metodo: c.metodo, cuotas: c.cuotas, billetera: c.billetera, pagador: c.pagador_nombre ?? null,
    aviso: c.aviso, resolucion: c.resolucion, motivo: c.motivo,
    medio_real: pago ? medioReal(c.medio_elegido, pago as Pick<PagoNave, "metodo" | "cuotas">) : null,
  };
}

async function leer(db: SupabaseClient, id: string): Promise<CobroNave | null> {
  const { data } = await db.from("nave_cobros").select("*").eq("id", id).maybeSingle();
  return (data as CobroNave | null) ?? null;
}

/** Marca como vencidos los cobros pendientes que ya pasaron su hora (con un margen por si el pago se está procesando). */
async function vencerViejos(db: SupabaseClient, amb: AmbienteNave) {
  await db.from("nave_cobros").update({ estado: "vencido", actualizado_en: ahora() })
    .eq("ambiente", amb).eq("estado", "pendiente").lt("expira_en", new Date(Date.now() - 120_000).toISOString());
}

export async function crearCobro(db: SupabaseClient, x: {
  ventaId: string; monto: number; medio: MedioNave; prueba: boolean; usuarioId: string; terminal?: string | null; turnoId?: string | null; diferenciaDe?: string | null;
}): Promise<CobroNave> {
  const amb = ambienteDe(x.prueba);
  const c = config(amb);
  // Un solo QR: no se puede cargar otro monto mientras hay un cobro esperando
  await vencerViejos(db, amb);
  const { data: otros } = await db.from("nave_cobros").select("id, venta_id, monto, medio_elegido").eq("ambiente", amb).eq("estado", "pendiente").gt("expira_en", ahora());
  for (const p of (otros ?? []) as Pick<CobroNave, "id" | "venta_id" | "monto" | "medio_elegido">[]) {
    const mismo = p.venta_id === x.ventaId && mismoMonto(Number(p.monto), x.monto) && p.medio_elegido === x.medio;
    if (mismo) { const ya = await leer(db, p.id); if (ya) return ya; }
    throw new Error("El QR ya tiene otro cobro esperando. Cancelalo o esperá a que termine antes de cobrar otro.");
  }
  const expira = new Date(Date.now() + DURACION_COBRO * 1000).toISOString();
  const { data: fila, error } = await db.from("nave_cobros").insert({
    venta_id: x.ventaId, ambiente: amb, monto: x.monto, medio_elegido: x.medio, expira_en: expira,
    terminal: x.terminal?.slice(0, 40) ?? null, turno_id: x.turnoId ?? null, creado_por: x.usuarioId,
  }).select("*").single();
  if (error || !fila) throw new Error("No se pudo guardar el cobro. Probá de nuevo.");
  const cobro = fila as CobroNave;
  try {
    const prId = await crearCobroQR(amb, c, { cobroId: cobro.id, monto: x.monto, descripcion: `Venta ${x.ventaId.slice(0, 8).toUpperCase()}` });
    const { data: act } = await db.from("nave_cobros").update({ payment_request_id: prId, actualizado_en: ahora() }).eq("id", cobro.id).select("*").single();
    if (x.diferenciaDe) await db.from("nave_cobros").update({ resolucion: "diferencia", resuelto_por: x.usuarioId, resuelto_en: ahora() }).eq("id", x.diferenciaDe).is("resolucion", null);
    return act as CobroNave;
  } catch (e) {
    console.error("nave: no se pudo crear el cobro", (e as Error).message);
    await db.from("nave_cobros").update({ estado: "error", motivo: "Nave no aceptó el cobro", actualizado_en: ahora() }).eq("id", cobro.id);
    throw new Error("Nave no respondió. Revisá la conexión y probá de nuevo, o cobrá con otro medio.");
  }
}

/** Aplica a un cobro un pago consultado a Nave. Solo cuenta si el pago es de ese cobro, en nuestro QR y por el mismo monto. */
async function aplicarPago(db: SupabaseClient, cobro: CobroNave, p: PagoNave): Promise<CobroNave> {
  const c = config(cobro.ambiente);
  if (p.externalId !== cobro.id) return cobro;
  if (p.posId && p.posId !== c.posId) { console.error("nave: pago de otro QR", p.id); return cobro; }
  if (p.estado === "aprobado") {
    if (!mismoMonto(p.monto, Number(cobro.monto))) {
      await db.from("nave_cobros").update({ motivo: `Nave informó un monto distinto (${p.monto}). Revisar.`, actualizado_en: ahora() }).eq("id", cobro.id);
      return (await leer(db, cobro.id)) ?? cobro;
    }
    const pago = { metodo: p.metodo, cuotas: p.cuotas };
    const { data } = await db.from("nave_cobros").update({
      estado: "aprobado", payment_id: p.id, metodo: p.metodo, cuotas: p.cuotas, billetera: p.billetera?.slice(0, 60) ?? null,
      pagador_doc_tipo: p.docTipo?.slice(0, 10) ?? null, pagador_doc_nro: p.docNro?.replace(/\D/g, "").slice(0, 11) || null, pagador_nombre: p.nombre?.slice(0, 80) ?? null,
      aviso: avisoMedio(cobro.medio_elegido, pago), motivo: null, actualizado_en: ahora(),
    }).eq("id", cobro.id).in("estado", ["pendiente", "vencido", "rechazado"]).select("*");
    return (data?.[0] as CobroNave | undefined) ?? (await leer(db, cobro.id)) ?? cobro;
  }
  if (p.estado === "rechazado" && cobro.estado === "pendiente") {
    // Un pago rechazado no cierra el cobro: el cliente puede reintentar mientras el QR tenga el monto
    await db.from("nave_cobros").update({ motivo: p.motivo ? `Rechazado: ${p.motivo}`.slice(0, 200) : "El pago fue rechazado", actualizado_en: ahora() }).eq("id", cobro.id).eq("estado", "pendiente");
  }
  if (p.estado === "devuelto" || p.estado === "cancelado") {
    await db.from("nave_cobros").update({ estado: "devuelto", actualizado_en: ahora() }).eq("id", cobro.id).eq("estado", "aprobado");
  }
  return (await leer(db, cobro.id)) ?? cobro;
}

/** Estado actual de un cobro: si sigue pendiente, le pregunta a Nave (por si el aviso no llegó). */
export async function seguirCobro(db: SupabaseClient, id: string): Promise<CobroNave | null> {
  let cobro = await leer(db, id);
  if (!cobro || cobro.estado !== "pendiente" || !cobro.payment_request_id) return cobro;
  const c = config(cobro.ambiente);
  try {
    const i = await consultarIntencion(cobro.ambiente, c, cobro.payment_request_id);
    const aprobado = i.pagos.find((p) => p.estado === "APPROVED");
    if (aprobado) return await aplicarPago(db, cobro, await consultarPago(cobro.ambiente, c, aprobado.id));
    if (i.estado === "vencido" || i.estado === "cancelado") {
      await db.from("nave_cobros").update({ estado: i.estado, actualizado_en: ahora() }).eq("id", id).eq("estado", "pendiente");
    } else if (i.estado === "rechazado") {
      const ult = i.pagos[i.pagos.length - 1];
      if (ult) cobro = await aplicarPago(db, cobro, await consultarPago(cobro.ambiente, c, ult.id));
      await db.from("nave_cobros").update({ estado: "rechazado", actualizado_en: ahora() }).eq("id", id).eq("estado", "pendiente");
    } else if (Date.parse(cobro.expira_en) < Date.now() - 120_000) {
      await db.from("nave_cobros").update({ estado: "vencido", actualizado_en: ahora() }).eq("id", id).eq("estado", "pendiente");
    }
  } catch (e) {
    console.error("nave: no se pudo consultar el cobro", (e as Error).message); // se vuelve a intentar en la próxima consulta
  }
  return leer(db, id);
}

export async function cancelarCobro(db: SupabaseClient, id: string): Promise<CobroNave | null> {
  const cobro = await seguirCobro(db, id); // si justo pagaron, no se cancela
  if (!cobro || cobro.estado !== "pendiente") return cobro;
  if (cobro.payment_request_id) {
    try { await cancelarIntencion(cobro.ambiente, config(cobro.ambiente), cobro.payment_request_id); }
    catch (e) {
      const final = await seguirCobro(db, id);
      if (final?.estado !== "pendiente") return final;
      throw new Error(`Nave no dejó cancelar el cobro: ${(e as Error).message}. Si el cliente no pagó, va a vencer solo en unos minutos.`);
    }
  }
  await db.from("nave_cobros").update({ estado: "cancelado", actualizado_en: ahora() }).eq("id", id).eq("estado", "pendiente");
  return leer(db, id);
}

/** Devuelve al cliente un pago aprobado (anulación en las primeras 24 h, devolución después). */
export async function devolverCobro(db: SupabaseClient, id: string, usuarioId: string): Promise<CobroNave | null> {
  const cobro = await leer(db, id);
  if (!cobro) return null;
  if (cobro.estado !== "aprobado" || !cobro.payment_id) throw new Error("Solo se puede devolver un pago aprobado.");
  const p = await devolverPago(cobro.ambiente, config(cobro.ambiente), cobro.payment_id);
  if (p.estado !== "devuelto" && p.estado !== "cancelado") throw new Error("Nave no confirmó la devolución. Revisalo en el panel de Nave.");
  await db.from("nave_cobros").update({ estado: "devuelto", resolucion: "devuelto", resuelto_por: usuarioId, resuelto_en: ahora(), actualizado_en: ahora() }).eq("id", id);
  return leer(db, id);
}

export async function aceptarCobro(db: SupabaseClient, id: string, usuarioId: string): Promise<CobroNave | null> {
  await db.from("nave_cobros").update({ resolucion: "aceptado", resuelto_por: usuarioId, resuelto_en: ahora(), actualizado_en: ahora() })
    .eq("id", id).eq("estado", "aprobado").not("aviso", "is", null).or("resolucion.is.null,resolucion.eq.diferencia");
  return leer(db, id);
}

/**
 * Aviso de Nave (POST a nuestra URL de notificación). Del aviso solo se usa el payment_id: el pago se consulta
 * a Nave con nuestras credenciales y se aplica solo si corresponde a uno de nuestros cobros.
 * Devuelve false si hay que pedirle a Nave que reintente (no pudimos consultar).
 */
export async function recibirAviso(db: SupabaseClient, amb: AmbienteNave, body: unknown): Promise<boolean> {
  const paymentId = (body as { payment_id?: unknown } | null)?.payment_id;
  if (!idNaveValido(paymentId)) return true; // aviso inválido: no hay nada que reintentar
  const c = configNave(amb);
  if (!c) return true;
  let p: PagoNave;
  try { p = await consultarPago(amb, c, paymentId); } catch (e) { console.error("nave: aviso sin poder consultar el pago", (e as Error).message); return false; }
  if (!p.externalId || !/^[0-9a-f-]{36}$/i.test(p.externalId)) return true;
  const cobro = await leer(db, p.externalId);
  if (!cobro || cobro.ambiente !== amb) return true;
  await aplicarPago(db, cobro, p);
  return true;
}

// ---------- Para el cierre de caja y la factura ----------

/** Lo cobrado con Nave por venta (pagos aprobados; los devueltos no cuentan). */
export async function cobradoConNave(db: SupabaseClient, ventaIds: string[]): Promise<Map<string, { total: number; cobros: CobroNave[] }>> {
  const res = new Map<string, { total: number; cobros: CobroNave[] }>();
  const ids = [...new Set(ventaIds)].filter((x) => /^[0-9a-f-]{36}$/i.test(x));
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await db.from("nave_cobros").select("*").in("venta_id", ids.slice(i, i + 200)).eq("estado", "aprobado");
    if (error) return res; // sin la migración 0039
    for (const c of (data ?? []) as CobroNave[]) {
      const x = res.get(c.venta_id) ?? { total: 0, cobros: [] };
      x.total = Math.round((x.total + Number(c.monto)) * 100) / 100;
      x.cobros.push(c);
      res.set(c.venta_id, x);
    }
  }
  return res;
}

/**
 * Separa las ventas que se cobraron enteras con Nave (ya confirmadas con Nave: no se cruzan con Mercado Pago)
 * del resto. Una venta cuenta como cobrada con Nave si lo aprobado suma su total.
 */
export async function separarCobradasConNave<V extends { id: string; total: number | string }>(db: SupabaseClient, ventas: V[]) {
  const nave = await cobradoConNave(db, ventas.map((v) => v.id));
  const conNave = new Set(ventas.filter((v) => { const n = nave.get(v.id); return !!n && Math.abs(n.total - Number(v.total)) < 0.05; }).map((v) => v.id));
  return { resto: ventas.filter((v) => !conNave.has(v.id)), conNave, nave };
}
