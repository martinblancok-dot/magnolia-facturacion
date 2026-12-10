// La caja pide cargar el monto de una venta en el QR de Nave.
import { NextResponse } from "next/server";
import { MEDIOS_NAVE, type MedioNave } from "@/lib/nave";
import { clienteServidor } from "@/lib/supabase/almacen";
import { crearCobro, paraCaja, type CobroNave } from "@/lib/supabase/nave";
import { error, esUuid, usuarioNave } from "../acceso";

export const maxDuration = 30;

export async function POST(req: Request) {
  const b = (await req.json().catch(() => null)) as {
    venta_id?: unknown; medio?: unknown; monto?: unknown; prueba?: unknown; terminal?: unknown; turno_id?: unknown; diferencia_de?: unknown;
  } | null;
  if (!b) return error("pedido vacío");
  const prueba = b.prueba === true;
  const a = await usuarioNave(prueba);
  if (a instanceof NextResponse) return a;
  const monto = Math.round(Number(b.monto) * 100) / 100;
  if (!esUuid(b.venta_id)) return error("venta inválida");
  if (!MEDIOS_NAVE.includes(b.medio as MedioNave)) return error("medio de pago inválido para Nave");
  if (!(monto > 0) || monto > 50_000_000) return error("monto inválido");
  if (b.turno_id != null && !esUuid(b.turno_id)) return error("caja inválida");
  if (b.diferencia_de != null && !esUuid(b.diferencia_de)) return error("cobro inválido");
  const db = clienteServidor();
  // Cobro de la diferencia: tiene que ser de un pago aprobado de esta misma venta que quedó con aviso
  if (b.diferencia_de) {
    const { data: orig } = await db.from("nave_cobros").select("venta_id, estado, aviso, resolucion, ambiente").eq("id", b.diferencia_de).maybeSingle();
    const o = orig as Pick<CobroNave, "venta_id" | "estado" | "aviso" | "resolucion" | "ambiente"> | null;
    if (!o || o.venta_id !== b.venta_id || o.estado !== "aprobado" || !o.aviso || (o.resolucion && o.resolucion !== "diferencia") || o.ambiente !== (prueba ? "sandbox" : "produccion")) {
      return error("ese cobro no tiene una diferencia para cobrar");
    }
  }
  try {
    const c = await crearCobro(db, {
      ventaId: b.venta_id, monto, medio: b.medio as MedioNave, prueba, usuarioId: a.u.id,
      terminal: typeof b.terminal === "string" ? b.terminal : null, turnoId: (b.turno_id as string | null) ?? null, diferenciaDe: (b.diferencia_de as string | null) ?? null,
    });
    return NextResponse.json(paraCaja(c));
  } catch (e) {
    return error((e as Error).message, 409);
  }
}
