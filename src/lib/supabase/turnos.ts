// Cierre de caja del lado del servidor: junta ventas, movimientos y cobros de Mercado Pago del turno.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { MedioPago } from "../caja";
import { cruzarPagos, MINUTOS_ANTES, MINUTOS_DESPUES, resumenTurno, type CobroMP, type MovimientoCaja, type VentaTurno } from "../cierre";
import { traerCobros } from "../mercadopago";
import { guardarCobros, traerEmisores } from "./almacen";
import { separarCobradasConNave } from "./nave";

export interface Turno {
  id: string; local_id: number; terminal: string | null; abierta_en: string; fondo_inicial: number;
  cerrada_en: string | null; efectivo_esperado: number | null; efectivo_contado: number | null; diferencia: number | null;
  deja_en_caja: number | null; billetes: unknown; resumen: unknown; notas: string | null; corregido_en?: string | null;
}

export interface MovimientoTurno {
  id: string; tipo: "retiro" | "gasto" | "ingreso"; monto: number; motivo: string | null; creado_en: string;
  anulado?: boolean; anulado_en?: string | null; motivo_anulacion?: string | null;
}

const minutos = (iso: string, m: number) => new Date(Date.parse(iso) + m * 60_000).toISOString();

/** Trae a la base los cobros nuevos de las cuentas de Mercado Pago (de todos los emisores). */
export async function refrescarCobros(db: SupabaseClient, desdeISO: string): Promise<string[]> {
  const errores: string[] = [];
  for (const e of await traerEmisores(db).catch(() => [])) {
    if (!e.mpToken) continue;
    try {
      await guardarCobros(db, e.usuarioId, await traerCobros(e.mpToken, desdeISO, new Date().toISOString()));
    } catch (err) {
      errores.push(`${e.nombre}: ${(err as Error).message}`);
    }
  }
  return errores;
}

export async function calcularCierre(db: SupabaseClient, turnoId: string, refrescar: boolean) {
  const { data: turno } = await db.from("turnos_caja").select("*").eq("id", turnoId).maybeSingle();
  if (!turno) return null;
  const t = turno as Turno;
  const hasta = t.cerrada_en ?? new Date().toISOString();
  const erroresMP = refrescar ? await refrescarCobros(db, minutos(t.abierta_en, -180)) : [];

  const [{ data: ventas }, { data: movs }, { data: delPeriodo }, { data: cobros }, { data: items }] = await Promise.all([
    db.from("ventas").select("*").eq("turno_id", t.id).order("creada_en"),
    db.from("caja_movimientos").select("*").eq("turno_id", t.id).order("creado_en"),
    // ventas no-efectivo de los DOS locales en el período: un mismo cobro de MP puede ser del otro local
    db.from("ventas").select("*").eq("prueba", false) // las de la caja de prueba no compiten por los cobros reales
      .neq("medio_pago", "efectivo").gte("creada_en", minutos(t.abierta_en, -MINUTOS_DESPUES)).lte("creada_en", minutos(hasta, MINUTOS_ANTES)),
    db.from("cobros").select("id, fecha_hora, importe, origen")
      .gte("fecha_hora", minutos(t.abierta_en, -MINUTOS_ANTES)).lte("fecha_hora", minutos(hasta, MINUTOS_DESPUES)),
    db.from("venta_items").select("nombre, sku, cantidad, total, ventas!inner(turno_id, anulada)").eq("ventas.turno_id", t.id).eq("ventas.anulada", false),
  ]);

  const vs = (ventas ?? []).map((v) => ({ ...v, total: Number(v.total) })) as VentaTurno[];
  // Los movimientos anulados se muestran tachados pero no cuentan
  const movimientos = (movs ?? []) as MovimientoTurno[];
  const resumen = resumenTurno(Number(t.fondo_inicial), vs, movimientos.filter((m) => !m.anulado).map((m) => ({ tipo: m.tipo, monto: Number(m.monto) })) as MovimientoCaja[]);
  const pagosCC = await pagosCCParaCruce(db, minutos(t.abierta_en, -MINUTOS_DESPUES), minutos(hasta, MINUTOS_ANTES));
  // Las ventas cobradas con el QR de Nave ya están confirmadas con Nave: no compiten por los cobros de Mercado Pago
  const periodo = ((delPeriodo ?? []) as (VentaTurno & { local_id: number; terminal?: string | null })[]).filter((v) => !v.terminal?.startsWith("Aronium")).map((v) => ({ ...v, total: Number(v.total) }));
  const nave = await separarCobradasConNave(db, [...periodo, ...vs.filter((v) => !periodo.some((p) => p.id === v.id))]);
  const verificadosNave = vs.filter((v) => !v.anulada && nave.conNave.has(v.id)).length;
  const { data: naveTurno } = await db.from("nave_cobros").select("id, venta_id, monto, actualizado_en").eq("turno_id", t.id).eq("estado", "aprobado");
  const naveSinVenta = ((naveTurno ?? []) as { id: string; venta_id: string; monto: number; actualizado_en: string }[])
    .filter((n) => !vs.some((v) => v.id === n.venta_id)).map((n) => ({ id: n.id, venta_id: n.venta_id, monto: Number(n.monto), fecha_hora: n.actualizado_en }));
  const cruce = cruzarPagos(
    [...periodo.filter((v) => !nave.conNave.has(v.id)), ...pagosCC],
    ((cobros ?? []) as CobroMP[]).map((c) => ({ ...c, importe: Number(c.importe) })),
  );
  const idsTurno = new Set(vs.map((v) => v.id));
  // Cobros que caen dentro del horario de ESTE turno y no se cruzaron con ninguna venta de ningún local
  const desdeMs = Date.parse(t.abierta_en), hastaMs = Date.parse(hasta);
  const cobrosSinVenta = cruce.cobrosSinVenta.filter((c) => Date.parse(c.fecha_hora) >= desdeMs && Date.parse(c.fecha_hora) <= hastaMs);

  // Productos más vendidos del turno
  const top = new Map<string, { nombre: string; cantidad: number; total: number }>();
  for (const i of items ?? []) {
    const k = i.sku ?? i.nombre;
    const x = top.get(k) ?? { nombre: i.nombre, cantidad: 0, total: 0 };
    x.cantidad += Number(i.cantidad); x.total += Number(i.total);
    top.set(k, x);
  }

  return {
    turno: t,
    ventas: vs,
    movimientos,
    resumen,
    alertas: {
      ventasSinCobro: cruce.ventasSinCobro.filter((v) => idsTurno.has(v.id)),
      verificadosNave,
      naveSinVenta,
      cobrosSinVenta,
      verificados: cruce.encontrados.filter((e) => idsTurno.has(e.ventaId)).length,
      erroresMP,
    },
    top: [...top.values()].sort((a, b) => b.total - a.total).slice(0, 10),
  };
}

/** Pagos de cuentas corrientes con transferencia/tarjeta/QR, como "ventas" para cruzarlos con los cobros de MP. */
async function pagosCCParaCruce(db: SupabaseClient, desde: string, hasta: string): Promise<VentaTurno[]> {
  const { data, error } = await db.from("cc_pagos").select("id, creado_en, medio, monto").eq("anulado", false).eq("prueba", false).neq("medio", "efectivo")
    .gte("creado_en", desde).lte("creado_en", hasta).limit(2000);
  if (error) return []; // sin la migración 0026
  return (data ?? []).map((p) => ({ id: p.id, creada_en: p.creado_en, medio_pago: p.medio as MedioPago, total: Number(p.monto) }));
}

export type Cierre = NonNullable<Awaited<ReturnType<typeof calcularCierre>>>;

/**
 * Transferencias "para revisar" que coinciden con una venta de la caja (mismo importe ±$1, de 60 min antes
 * a 90 min después de cobrar) pasan solas a "Por facturar". Cruza con los cobros de las dos cuentas a la vez,
 * así una venta no confirma dos transferencias. Devuelve cuántas confirmó.
 */
export async function confirmarTransferenciasConCaja(db: SupabaseClient, desdeISO: string): Promise<number> {
  const hasta = new Date().toISOString();
  const [{ data: cobros, error: e1 }, { data: ventas, error: e2 }] = await Promise.all([
    db.from("cobros").select("id, fecha_hora, importe, origen, estado").gte("fecha_hora", minutos(desdeISO, -MINUTOS_DESPUES)).lte("fecha_hora", hasta).limit(5000),
    db.from("ventas").select("*").eq("anulada", false).eq("prueba", false).neq("medio_pago", "efectivo")
      .gte("creada_en", minutos(desdeISO, -MINUTOS_DESPUES)).lte("creada_en", hasta).limit(5000),
  ]);
  if (e1 || e2 || !cobros?.length) return 0;
  if (!cobros.some((c) => c.estado === "revisar")) return 0;
  const pagosCC = await pagosCCParaCruce(db, minutos(desdeISO, -MINUTOS_DESPUES), hasta);
  if (!ventas?.length && !pagosCC.length) return 0;
  const { resto } = await separarCobradasConNave(db, ((ventas ?? []) as (VentaTurno & { terminal?: string | null })[]).filter((v) => !v.terminal?.startsWith("Aronium")).map((v) => ({ ...v, total: Number(v.total) })));
  const cruce = cruzarPagos(
    [...resto, ...pagosCC],
    (cobros as CobroMP[]).map((c) => ({ ...c, importe: Number(c.importe) })),
  );
  const revisar = new Set(cobros.filter((c) => c.estado === "revisar").map((c) => c.id));
  const ids = cruce.encontrados.map((e) => e.cobroId).filter((id) => revisar.has(id));
  if (!ids.length) return 0;
  const { data } = await db.from("cobros").update({ estado: "a_facturar", mensaje: null }).in("id", ids).eq("estado", "revisar").select("id");
  return data?.length ?? 0;
}
