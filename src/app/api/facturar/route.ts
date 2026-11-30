// Botón "Facturar" de la caja: factura a mano una venta o un pago de cuenta corriente. Solo Martín y Sofi.
import { NextResponse } from "next/server";
import { armarReceptor } from "@/lib/factura-caja";
import { clienteServidor } from "@/lib/supabase/almacen";
import { facturarDesdeCaja, titularDelPago } from "@/lib/supabase/factura-caja";
import { perfilDe, usuarioDeLaSesion } from "@/lib/supabase/sesion";

export const maxDuration = 60;
const UUID = /^[0-9a-f-]{36}$/i;

export async function POST(req: Request) {
  const u = await usuarioDeLaSesion();
  if (!u || (await perfilDe(u.id)).rol !== "duenio") return NextResponse.json({ error: "Solo Martín y Sofi pueden facturar." }, { status: 403 });
  const b = (await req.json().catch(() => null)) as { venta_id?: string; cc_pago_id?: string; documento?: string; condicion_iva?: number; nombre?: string } | null;
  const origen = b?.venta_id && UUID.test(b.venta_id) ? { tipo: "venta" as const, id: b.venta_id }
    : b?.cc_pago_id && UUID.test(b.cc_pago_id) ? { tipo: "cc_pago" as const, id: b.cc_pago_id } : null;
  if (!origen) return NextResponse.json({ error: "Falta indicar qué venta o pago facturar." }, { status: 400 });
  const r = armarReceptor({ documento: b?.documento, condicion_iva: b?.condicion_iva, nombre: b?.nombre });
  if (!r.receptor) return NextResponse.json({ error: r.error }, { status: 400 });
  try {
    return NextResponse.json(await facturarDesdeCaja(clienteServidor(), origen, r.receptor, u.id));
  } catch (e) { return NextResponse.json({ error: (e as Error).message }, { status: 400 }); }
}

/** Titular del pago (para facturar a nombre de quien transfirió), si Mercado Pago lo informa. */
export async function GET(req: Request) {
  const u = await usuarioDeLaSesion();
  if (!u || (await perfilDe(u.id)).rol !== "duenio") return NextResponse.json({ error: "Solo Martín y Sofi." }, { status: 403 });
  const q = new URL(req.url).searchParams;
  const v = q.get("venta_id"), c = q.get("cc_pago_id");
  const origen = v && UUID.test(v) ? { tipo: "venta" as const, id: v } : c && UUID.test(c) ? { tipo: "cc_pago" as const, id: c } : null;
  if (!origen) return NextResponse.json({ titular: null });
  try { return NextResponse.json({ titular: await titularDelPago(clienteServidor(), origen) }); }
  catch { return NextResponse.json({ titular: null }); }
}
