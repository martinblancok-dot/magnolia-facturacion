// Facturar a mano una venta de la caja (o un pago de cuenta corriente) con el botón "Facturar".
// Nunca factura solo: lo pide una persona. Si el pago es por transferencia o tarjeta, primero se
// comprueba que haya entrado en Mercado Pago; y una venta o pago no puede tener dos facturas.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { MedioPago } from "../caja";
import { cruzarPagos, MINUTOS_ANTES, MINUTOS_DESPUES, type CobroMP, type VentaTurno } from "../cierre";
import { armarDetalle, motivoNoFacturable, partesAVerificar, type LineaDetalle, type Receptor } from "../factura-caja";
import { obtenerTicket } from "../facturador";
import { diaArgentina, fechaParaFactura } from "../fechas";
import { numeroFactura } from "../formato";
import { traerCobros } from "../mercadopago";
import { pedirTicket } from "../arca/wsaa";
import { solicitarCAE, ultimoNumero, type Credenciales } from "../arca/wsfe";
import { almacenSupabase, guardarCobros, traerEmisores } from "./almacen";
import { separarCobradasConNave, idCobroNave } from "./nave";

export type OrigenFactura = { tipo: "venta" | "cc_pago"; id: string };
export interface ResultadoFacturaCaja { facturaId: string; numero: string; importe: number; cae: string; emisor: string; ambiente: string }

const minutos = (iso: string, m: number) => new Date(Date.parse(iso) + m * 60_000).toISOString();
const ESTADOS_LIBRES = ["revisar", "a_facturar", "error"];

interface DatosOrigen {
  creadaEn: string;
  total: number;
  venta: { medio_pago: string; total: number; anulada?: boolean; prueba?: boolean; pagos?: { medio: string; monto: number }[] | null };
  detalle: LineaDetalle[];
}

async function cargarOrigen(db: SupabaseClient, o: OrigenFactura): Promise<DatosOrigen> {
  if (o.tipo === "venta") {
    const { data: v } = await db.from("ventas").select("*").eq("id", o.id).maybeSingle();
    if (!v) throw new Error("Esa venta todavía no llegó al servidor. Si no hay internet, esperá a que se sincronice y volvé a intentar.");
    const { data: items } = await db.from("venta_items").select("nombre, cantidad, precio_unitario, total").eq("venta_id", o.id).order("n");
    return {
      creadaEn: v.creada_en, total: Number(v.total),
      venta: { medio_pago: v.medio_pago, total: Number(v.total), anulada: v.anulada, prueba: v.prueba, pagos: v.pagos },
      detalle: armarDetalle(items ?? [], Number(v.total)),
    };
  }
  const { data: p } = await db.from("cc_pagos").select("*").eq("id", o.id).maybeSingle();
  if (!p) throw new Error("No encontré ese pago.");
  const { data: c } = await db.from("clientes_cc").select("nombre").eq("id", p.cliente_id).maybeSingle();
  const total = Number(p.monto);
  return {
    creadaEn: p.creado_en, total,
    venta: { medio_pago: p.medio, total, anulada: p.anulado, prueba: p.prueba },
    detalle: [{ nombre: `Pago de cuenta corriente${c?.nombre ? ` - ${c.nombre}` : ""}`, cantidad: 1, precio_unitario: total, total }],
  };
}

/** Busca el cobro de Mercado Pago de cada parte no-efectivo del pago. Devuelve los cobros o null si falta alguno. */
async function cobrosDelPago(db: SupabaseClient, o: OrigenFactura, d: DatosOrigen) {
  const desde = minutos(d.creadaEn, -MINUTOS_DESPUES);
  const hasta = minutos(d.creadaEn, MINUTOS_ANTES + 180); // el cruce mira ventanas anchas para no pisar otras ventas
  const [{ data: cobros }, { data: ventas }, { data: ccs }] = await Promise.all([
    db.from("cobros").select("id, usuario_id, fecha_hora, importe, origen, estado").gte("fecha_hora", desde).lte("fecha_hora", hasta).limit(3000),
    db.from("ventas").select("*").eq("anulada", false).eq("prueba", false).neq("medio_pago", "efectivo").gte("creada_en", desde).lte("creada_en", hasta).limit(3000),
    db.from("cc_pagos").select("id, creado_en, medio, monto").eq("anulado", false).eq("prueba", false).neq("medio", "efectivo").gte("creado_en", desde).lte("creado_en", hasta).limit(2000),
  ]);
  const { resto } = await separarCobradasConNave(db, (ventas ?? []).filter((v) => !String(v.terminal ?? "").startsWith("Aronium")).map((v) => ({ ...v, total: Number(v.total) })));
  const ventasCruce: VentaTurno[] = [
    ...resto,
    ...(ccs ?? []).map((p) => ({ id: p.id, creada_en: p.creado_en, medio_pago: p.medio as MedioPago, total: Number(p.monto) })),
  ];
  const cruce = cruzarPagos(ventasCruce, (cobros ?? []).map((c) => ({ ...c, importe: Number(c.importe) })) as CobroMP[]);
  const mios = cruce.encontrados.filter((e) => e.ventaId === o.id);
  const porId = new Map((cobros ?? []).map((c) => [c.id, c]));
  return { encontrados: mios.map((e) => porId.get(e.cobroId)!).filter(Boolean), esperados: partesAVerificar(d.venta).length };
}

/** Trae de Mercado Pago lo último (por si la tarea automática todavía no pasó). */
async function actualizarCobros(db: SupabaseClient, creadaEn: string) {
  const desde = minutos(creadaEn, -MINUTOS_ANTES - 60);
  for (const e of await traerEmisores(db)) {
    if (!e.mpToken) continue;
    try { await guardarCobros(db, e.usuarioId, await traerCobros(e.mpToken, desde, new Date().toISOString())); } catch { /* si falla, se sigue con lo que hay */ }
  }
}

export async function facturarDesdeCaja(
  db: SupabaseClient,
  o: OrigenFactura,
  receptor: Receptor,
  usuarioSesionId: string,
): Promise<ResultadoFacturaCaja> {
  const col = o.tipo === "venta" ? "venta_id" : "cc_pago_id";
  const { data: previa } = await db.from("facturas").select("punto_venta, numero").eq(col, o.id).maybeSingle();
  if (previa) throw new Error(`Esto ya está facturado: ${numeroFactura(previa.punto_venta, previa.numero)}.`);

  const d = await cargarOrigen(db, o);
  const motivo = motivoNoFacturable(d.venta);
  if (motivo) throw new Error(motivo);

  // Un solo pedido a la vez por venta (evita facturar dos veces si se aprieta el botón dos veces)
  const clave = `facturando:${o.id}`;
  const { error: eLock } = await db.from("ajustes").insert({ clave, valor: new Date().toISOString() });
  if (eLock) {
    const { data: l } = await db.from("ajustes").select("valor").eq("clave", clave).maybeSingle();
    if (l && Date.now() - Date.parse(l.valor) < 2 * 60_000) throw new Error("Ya se está facturando, esperá un momento.");
    await db.from("ajustes").upsert({ clave, valor: new Date().toISOString() }); // pedido viejo que quedó colgado
  }
  const cobrosReservados: { id: string; estado: string }[] = [];
  let reservaConfirmada = false;
  try {
    // ---- 1) Verificar el pago en Mercado Pago (todo lo que no es efectivo)
    let emisorId: string | null = null;
    let cobros: { id: string; usuario_id: string; estado: string }[] = [];
    const conNave = o.tipo === "venta" && (await separarCobradasConNave(db, [{ id: o.id, total: d.total }])).conNave.has(o.id);
    if (conNave) {
      // Cobrada con el QR de Nave (ya confirmada con Nave): se factura con la cuenta de ARCA de Nave (la de Martín)
      const { data: aj } = await db.from("ajustes").select("clave, valor").in("clave", ["emisor_nave", "emisor_efectivo"]);
      emisorId = aj?.find((x) => x.clave === "emisor_nave")?.valor ?? aj?.find((x) => x.clave === "emisor_efectivo")?.valor ?? usuarioSesionId;
      // Si la tarea automática ya la pasó a "Por facturar", se reserva ese cobro para no facturarla dos veces
      const { data: enLista } = await db.from("cobros").select("id, usuario_id, estado").eq("mp_id", idCobroNave(o.id));
      for (const c of enLista ?? []) {
        if (c.estado === "facturado" || c.estado === "enviando") throw new Error("Esta venta cobrada con Nave ya fue facturada (o se está facturando ahora).");
        if (!ESTADOS_LIBRES.includes(c.estado)) throw new Error("El cobro de Nave de esta venta está marcado como que no es una venta.");
        emisorId = c.usuario_id;
      }
      cobros = (enLista ?? []) as typeof cobros;
    } else if (partesAVerificar(d.venta).length > 0) {
      let r = await cobrosDelPago(db, o, d);
      if (r.encontrados.length < r.esperados) { await actualizarCobros(db, d.creadaEn); r = await cobrosDelPago(db, o, d); }
      if (r.encontrados.length < r.esperados) throw new Error("El pago todavía no figura en Mercado Pago. Esperá a que se acredite y volvé a intentar: no se factura hasta que entre.");
      cobros = r.encontrados as typeof cobros;
      for (const c of cobros) {
        if (c.estado === "facturado" || c.estado === "enviando") throw new Error("Ese pago de Mercado Pago ya fue facturado.");
        if (!ESTADOS_LIBRES.includes(c.estado)) throw new Error("Ese pago de Mercado Pago está marcado como que no es una venta.");
      }
      emisorId = cobros[0].usuario_id;
    } else {
      // Efectivo: siempre la cuenta elegida para el efectivo (la de Martín); si no está configurada, la de quien factura
      const { data: aj } = await db.from("ajustes").select("valor").eq("clave", "emisor_efectivo").maybeSingle();
      emisorId = aj?.valor ?? usuarioSesionId;
    }
    const [emisor] = await traerEmisores(db, emisorId!);
    if (!emisor) throw new Error("La cuenta de ARCA que corresponde todavía no está configurada (certificado y punto de venta).");

    // Reservar los cobros para que la tarea automática no los facture también
    for (const c of cobros) {
      const { data: tomado } = await db.from("cobros").update({ estado: "enviando", mensaje: null }).eq("id", c.id).in("estado", ESTADOS_LIBRES).select("id");
      if (!tomado?.length) throw new Error("Ese pago de Mercado Pago se está facturando en este momento.");
      cobrosReservados.push({ id: c.id, estado: c.estado });
    }

    // ---- 2) Pedir la factura a ARCA
    const almacen = almacenSupabase(db);
    const ticket = await obtenerTicket(emisor, almacen, { pedirTicket, ultimoNumero, solicitarCAE }, new Date());
    const cred: Credenciales = { ambiente: emisor.ambiente, cuit: emisor.cuit, token: ticket.token, sign: ticket.sign };
    const hoy = diaArgentina();
    const ultimaFecha = (await almacen.ultimaFechaEmitida(emisor.usuarioId, emisor.puntoVenta, emisor.ambiente)) ?? undefined;
    const { fecha, fueraDeTermino } = fechaParaFactura(hoy, hoy, ultimaFecha);
    const numero = (await ultimoNumero(cred, emisor.puntoVenta)) + 1;
    let res;
    try {
      res = await solicitarCAE(cred, { puntoVenta: emisor.puntoVenta, numero, fecha, importe: d.total, docTipo: receptor.docTipo, docNro: receptor.docNro, condicionIva: receptor.condIva });
    } catch (err) {
      // No sabemos si ARCA llegó a aprobarla: el pago queda marcado para revisar a mano en ARCA
      reservaConfirmada = true;
      for (const c of cobrosReservados) await db.from("cobros").update({ estado: "error", mensaje: `[VERIFICAR EN ARCA] Sin respuesta clara de ARCA al facturar desde la caja: ${(err as Error).message}` }).eq("id", c.id);
      throw new Error("ARCA no respondió con claridad. Revisá en ARCA si la factura salió antes de volver a intentar.");
    }
    if (!res.aprobada || !res.cae || !res.caeVence) throw new Error(`ARCA rechazó la factura: ${res.mensajes.join("; ") || "sin detalle"}`);

    // ---- 3) Guardar
    const { data: fila, error: eIns } = await db.from("facturas").insert({
      usuario_id: emisor.usuarioId, cobro_id: cobros.length === 1 ? cobros[0].id : null, venta_id: o.tipo === "venta" ? o.id : null,
      cc_pago_id: o.tipo === "cc_pago" ? o.id : null, ambiente: emisor.ambiente, punto_venta: emisor.puntoVenta, numero, fecha, importe: d.total,
      cae: res.cae, cae_vence: res.caeVence, fuera_de_termino: fueraDeTermino,
      receptor_doc_tipo: receptor.docTipo === 99 ? null : receptor.docTipo, receptor_doc_nro: receptor.docTipo === 99 ? null : receptor.docNro,
      receptor_nombre: receptor.nombre, receptor_cond_iva: receptor.condIva, detalle: d.detalle,
    }).select("id").single();
    reservaConfirmada = true;
    if (eIns) {
      for (const c of cobrosReservados) await db.from("cobros").update({ estado: "error", mensaje: `[VERIFICAR EN ARCA] Factura N° ${numeroFactura(emisor.puntoVenta, numero)} aprobada (CAE ${res.cae}) pero no se pudo guardar.` }).eq("id", c.id);
      throw new Error(`ARCA la aprobó (N° ${numeroFactura(emisor.puntoVenta, numero)}, CAE ${res.cae}) pero no pude guardarla: ${eIns.message}. Anotá el número.`);
    }
    for (const c of cobrosReservados) await db.from("cobros").update({ estado: "facturado", mensaje: null }).eq("id", c.id);
    return { facturaId: fila.id, numero: numeroFactura(emisor.puntoVenta, numero), importe: d.total, cae: res.cae, emisor: emisor.nombre, ambiente: emisor.ambiente };
  } catch (err) {
    if (!reservaConfirmada) for (const c of cobrosReservados) await db.from("cobros").update({ estado: c.estado }).eq("id", c.id).eq("estado", "enviando");
    throw err;
  } finally {
    await db.from("ajustes").delete().eq("clave", clave);
  }
}

/** Titular del pago (quien transfirió o pagó) según Mercado Pago, para ofrecer facturarle a su nombre. */
export async function titularDelPago(db: SupabaseClient, o: OrigenFactura): Promise<{ nombre: string | null; documento: string | null } | null> {
  const d = await cargarOrigen(db, o);
  if (partesAVerificar(d.venta).length === 0) return null;
  if (o.tipo === "venta") {
    const n = await separarCobradasConNave(db, [{ id: o.id, total: d.total }]);
    if (n.conNave.has(o.id)) {
      const c = n.nave.get(o.id)!.cobros.find((x) => x.pagador_doc_nro || x.pagador_nombre);
      return c ? { nombre: c.pagador_nombre ?? null, documento: c.pagador_doc_nro ?? null } : null;
    }
  }
  const { encontrados } = await cobrosDelPago(db, o, d);
  if (!encontrados.length) return null;
  const { data, error } = await db.from("cobros").select("payer_doc_nro, payer_nombre").in("id", encontrados.map((c) => c.id));
  if (error) return null; // todavía sin la migración 0038
  const t = (data ?? []).find((x) => x.payer_doc_nro || x.payer_nombre);
  return t ? { nombre: t.payer_nombre ?? null, documento: t.payer_doc_nro ?? null } : null;
}
