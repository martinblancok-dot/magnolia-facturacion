// Cuentas corrientes: saldos, ficha de cada clienta y pagos. Solo se usa del lado del servidor.
import type { SupabaseClient } from "@supabase/supabase-js";
import { calcularDescuentoCC, pctEfectivoCC } from "../cc-descuento";

export interface ClienteCC { id: string; nombre: string; telefono: string | null; dni: string | null; notas: string | null; limite: number; activo: boolean; creado_en: string }
export interface SaldoCC { debe: number; compras: number; pagos: number; ultimaCompra: string | null; ultimoPago: string | null; deudaDesde: string | null }

const r2 = (n: number) => Math.round(n * 100) / 100;

/** Saldo de cada clienta (lo que debe = compras a cuenta − pagos). */
export async function saldosCC(db: SupabaseClient, ids?: string[]): Promise<Map<string, SaldoCC>> {
  let qv = db.from("ventas").select("cliente_cc_id, total, creada_en").eq("medio_pago", "cuenta").eq("anulada", false).not("cliente_cc_id", "is", null).order("creada_en");
  const pagosQ = (cols: string) => { let q = db.from("cc_pagos").select(cols).eq("anulado", false).order("creado_en"); if (ids) q = q.in("cliente_id", ids); return q.limit(20000); };
  if (ids) qv = qv.in("cliente_cc_id", ids);
  const [{ data: ventas, error: e1 }, conDesc] = await Promise.all([qv.limit(20000), pagosQ("cliente_id, monto, descuento, creado_en")]);
  // sin la migración 0036 todavía no existe la columna "descuento": se lee igual, sin ella
  const rp = conDesc.error && /descuento/.test(conDesc.error.message) ? await pagosQ("cliente_id, monto, creado_en") : conDesc;
  const e2 = rp.error;
  const pagos = (rp.data ?? []) as unknown as { cliente_id: string; monto: number | string; descuento?: number | string | null; creado_en: string }[];
  if (e1 || e2) throw new Error((e1 ?? e2)!.message);
  const res = new Map<string, SaldoCC>();
  const de = (id: string) => res.get(id) ?? (res.set(id, { debe: 0, compras: 0, pagos: 0, ultimaCompra: null, ultimoPago: null, deudaDesde: null }), res.get(id)!);
  // recorre en orden de fecha para saber desde cuándo debe (la última vez que estuvo en cero)
  const eventos = [
    ...(ventas ?? []).map((v) => ({ id: v.cliente_cc_id as string, monto: Number(v.total), fecha: v.creada_en as string, compra: true })),
    // la deuda baja por lo cobrado más lo que se descontó por pagar a tiempo
    ...pagos.map((p) => ({ id: p.cliente_id as string, monto: -(Number(p.monto) + Number(p.descuento ?? 0)), fecha: p.creado_en as string, compra: false })),
  ].sort((a, b) => a.fecha.localeCompare(b.fecha));
  for (const e of eventos) {
    const s = de(e.id);
    const antes = s.debe;
    s.debe = r2(s.debe + e.monto);
    if (e.compra) { s.compras = r2(s.compras + e.monto); s.ultimaCompra = e.fecha; } else { s.pagos = r2(s.pagos - e.monto); s.ultimoPago = e.fecha; }
    if (antes <= 0 && s.debe > 0) s.deudaDesde = e.fecha;
    if (s.debe <= 0) s.deudaDesde = null;
  }
  return res;
}

/** Descuento en efectivo de cada clienta: 15%, o más si lo que debe incluye productos de Navidad (20%). */
export async function pctEfectivoClientas(db: SupabaseClient, saldos: Map<string, SaldoCC>, ids: string[]): Promise<Map<string, number>> {
  const res = new Map<string, number>();
  if (!ids.length) return res;
  const { data } = await db.from("ventas").select("cliente_cc_id, creada_en, venta_items(sku, total)")
    .eq("medio_pago", "cuenta").eq("anulada", false).in("cliente_cc_id", ids).limit(20000);
  const lineas = new Map<string, { sku: string | null; total: number }[]>();
  for (const v of (data ?? []) as unknown as { cliente_cc_id: string; creada_en: string; venta_items: { sku: string | null; total: number | string }[] }[]) {
    const desde = saldos.get(v.cliente_cc_id)?.deudaDesde; // solo las compras de la deuda actual
    if (!desde || v.creada_en < desde) continue;
    const l = lineas.get(v.cliente_cc_id) ?? [];
    for (const i of v.venta_items ?? []) l.push({ sku: i.sku, total: Number(i.total) });
    lineas.set(v.cliente_cc_id, l);
  }
  for (const id of ids) res.set(id, pctEfectivoCC(lineas.get(id) ?? []));
  return res;
}

export async function clientesCC(db: SupabaseClient, soloActivas = true) {
  let q = db.from("clientes_cc").select("*").order("nombre");
  if (soloActivas) q = q.eq("activo", true);
  const { data, error } = await q;
  if (error) throw new Error(/clientes_cc/.test(error.message) ? "Falta correr la migración 0026_cuentas_corrientes.sql en Supabase." : error.message);
  const saldos = await saldosCC(db);
  const pcts = await pctEfectivoClientas(db, saldos, (data as ClienteCC[]).map((c) => c.id));
  return (data as ClienteCC[]).map((c) => ({ ...c, pctEfectivo: pcts.get(c.id) ?? 0.15, limite: Number(c.limite), saldo: saldos.get(c.id) ?? { debe: 0, compras: 0, pagos: 0, ultimaCompra: null, ultimoPago: null, deudaDesde: null } }));
}

/** Movimientos de una clienta con el saldo después de cada uno. */
export async function fichaCC(db: SupabaseClient, id: string) {
  const [{ data: cliente }, { data: ventas }, { data: pagos }] = await Promise.all([
    db.from("clientes_cc").select("*").eq("id", id).maybeSingle(),
    db.from("ventas").select("id, creada_en, local_id, total, anulada, cambio_de, venta_items(n, nombre, cantidad, total)").eq("cliente_cc_id", id).order("creada_en"),
    db.from("cc_pagos").select("*").eq("cliente_id", id).order("creado_en"),
  ]);
  if (!cliente) return null;
  type Mov = { tipo: "compra" | "cambio" | "pago"; id: string; fecha: string; monto: number; detalle: string; anulado: boolean; local_id?: number | null; medio?: string; cobrado?: number; descuento?: number; items?: { n: number; nombre: string; cantidad: number; total: number }[]; saldo: number };
  const movs: Mov[] = [
    ...(ventas ?? []).map((v) => ({ tipo: (v.cambio_de ? "cambio" : "compra") as Mov["tipo"], id: v.id, fecha: v.creada_en, monto: Number(v.total), anulado: v.anulada, local_id: v.local_id,
      detalle: v.cambio_de ? "Cambio / devolución" : "Compra", items: ((v.venta_items ?? []) as Mov["items"])!.sort((a, b) => a.n - b.n), saldo: 0 })),
    ...(pagos ?? []).map((p) => ({ tipo: "pago" as const, id: p.id, fecha: p.creado_en, monto: -(Number(p.monto) + Number(p.descuento ?? 0)), cobrado: Number(p.monto), descuento: Number(p.descuento ?? 0), anulado: p.anulado, local_id: p.local_id, medio: p.medio,
      detalle: `Pago${Number(p.descuento ?? 0) > 0 ? " con descuento" : ""}${p.nota ? ` · ${p.nota}` : ""}`, saldo: 0 })),
  ].sort((a, b) => a.fecha.localeCompare(b.fecha));
  let saldo = 0;
  for (const m of movs) { if (!m.anulado) saldo = r2(saldo + m.monto); m.saldo = saldo; }
  return { cliente: { ...(cliente as ClienteCC), limite: Number(cliente.limite) }, movimientos: movs.reverse(), saldo };
}

export const MEDIOS_PAGO_CC = ["efectivo", "transferencia", "debito", "credito", "cuotas", "qr"] as const;

/**
 * Registra un pago. Si es en efectivo y se indica una caja abierta, también suma a esa caja (como ingreso).
 * `monto` es la deuda que cancela (a precio de lista). Con `aplicar_descuento` (y dentro del plazo) entra menos plata
 * a la caja: la diferencia queda anotada como descuento y la deuda baja igual por el monto completo.
 */
export async function registrarPagoCC(db: SupabaseClient, p: { cliente_id: string; monto: number; medio: string; turno_id?: string | null; nota?: string | null; usuario_id: string; aplicar_descuento?: boolean; ahora?: Date }) {
  const montoLista = r2(Number(p.monto));
  if (!(montoLista > 0) || montoLista > 10_000_000) throw new Error("Monto inválido.");
  if (!(MEDIOS_PAGO_CC as readonly string[]).includes(p.medio)) throw new Error("Medio de pago inválido.");
  const { data: cliente } = await db.from("clientes_cc").select("id, nombre").eq("id", p.cliente_id).maybeSingle();
  if (!cliente) throw new Error("No encontré la clienta.");
  let descuento = 0;
  if (p.aplicar_descuento) {
    const saldo = (await saldosCC(db, [p.cliente_id])).get(p.cliente_id);
    const pctEfectivo = saldo ? (await pctEfectivoClientas(db, new Map([[p.cliente_id, saldo]]), [p.cliente_id])).get(p.cliente_id) : undefined;
    const d = calcularDescuentoCC({ monto: montoLista, medio: p.medio, debe: saldo?.debe ?? 0, deudaDesde: saldo?.deudaDesde ?? null, pctEfectivo, ahora: p.ahora });
    if (d.error) throw new Error(d.error);
    descuento = d.descuento;
  }
  const monto = r2(montoLista - descuento); // lo que realmente se cobra
  let turno: { id: string; local_id: number; prueba?: boolean } | null = null;
  if (p.turno_id) {
    const { data } = await db.from("turnos_caja").select("id, local_id, cerrada_en, prueba").eq("id", p.turno_id).maybeSingle();
    if (data && !data.cerrada_en) turno = { id: data.id, local_id: data.local_id, prueba: !!data.prueba };
  }
  const id = crypto.randomUUID();
  let movimiento_id: string | null = null;
  if (turno && p.medio === "efectivo") {
    movimiento_id = crypto.randomUUID();
    const { error } = await db.from("caja_movimientos").insert({ id: movimiento_id, turno_id: turno.id, tipo: "ingreso", monto, motivo: `Pago cuenta corriente: ${cliente.nombre}${descuento > 0 ? ` (con descuento de $${descuento.toLocaleString("es-AR")})` : ""}`, creado_en: new Date().toISOString(), usuario_id: p.usuario_id });
    if (error) throw new Error(error.message);
  }
  const { error } = await db.from("cc_pagos").insert({ id, cliente_id: p.cliente_id, monto, medio: p.medio, turno_id: turno?.id ?? null, movimiento_id, local_id: turno?.local_id ?? null, nota: p.nota?.slice(0, 200) || null, usuario_id: p.usuario_id, ...(descuento > 0 ? { descuento } : {}), ...(turno?.prueba ? { prueba: true } : {}) });
  if (error) {
    if (movimiento_id) await db.from("caja_movimientos").delete().eq("id", movimiento_id);
    throw new Error(error.message);
  }
  const saldo = (await saldosCC(db, [p.cliente_id])).get(p.cliente_id)?.debe ?? 0;
  return { id, saldo, cliente: cliente.nombre as string, entroACaja: !!movimiento_id, cobrado: monto, descuento, cancelado: montoLista };
}

/** Anula un pago (y lo saca de la caja si había entrado). */
export async function anularPagoCC(db: SupabaseClient, id: string) {
  const { data: p } = await db.from("cc_pagos").select("id, movimiento_id, turno_id, anulado").eq("id", id).maybeSingle();
  if (!p || p.anulado) return;
  if (p.movimiento_id) {
    const { data: t } = await db.from("turnos_caja").select("cerrada_en").eq("id", p.turno_id).maybeSingle();
    if (t?.cerrada_en) throw new Error("Ese pago entró a una caja que ya se cerró: no se puede anular.");
    await db.from("caja_movimientos").delete().eq("id", p.movimiento_id);
  }
  await db.from("cc_pagos").update({ anulado: true }).eq("id", id);
}
