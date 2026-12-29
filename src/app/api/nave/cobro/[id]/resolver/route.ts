// Qué hacer cuando el cliente pagó distinto de lo elegido (o hay que devolver un pago):
// "aceptar" (solo Martín y Sofi, queda quién lo autorizó) o "devolver" (se le devuelve la plata al cliente).
import { NextResponse } from "next/server";
import { clienteServidor } from "@/lib/supabase/almacen";
import { aceptarCobro, devolverCobro, paraCaja, type CobroNave } from "@/lib/supabase/nave";
import { error, esUuid, usuarioNave } from "../../../acceso";

export const maxDuration = 30;

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!esUuid(id)) return error("cobro inválido");
  const b = (await req.json().catch(() => null)) as { accion?: unknown } | null;
  const db = clienteServidor();
  const { data } = await db.from("nave_cobros").select("ambiente").eq("id", id).maybeSingle();
  if (!data) return error("cobro no encontrado", 404);
  const a = await usuarioNave((data as Pick<CobroNave, "ambiente">).ambiente === "sandbox");
  if (a instanceof NextResponse) return a;
  try {
    if (b?.accion === "aceptar") {
      if (!a.duenio) return error("Solo Martín o Sofi pueden aceptarlo así. Cobrá la diferencia o devolvé el pago.", 403);
      const c = await aceptarCobro(db, id, a.u.id);
      return c ? NextResponse.json(paraCaja(c)) : error("cobro no encontrado", 404);
    }
    if (b?.accion === "devolver") {
      const c = await devolverCobro(db, id, a.u.id);
      return c ? NextResponse.json(paraCaja(c)) : error("cobro no encontrado", 404);
    }
    return error("acción inválida");
  } catch (e) {
    return error((e as Error).message, 409);
  }
}
