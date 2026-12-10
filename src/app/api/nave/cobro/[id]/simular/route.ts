// Solo caja de prueba (sandbox): simula el pago de un cobro con el simulador de Nave, para probar sin un QR real.
import { NextResponse } from "next/server";
import { simularPagoSandbox } from "@/lib/nave";
import { clienteServidor } from "@/lib/supabase/almacen";
import { paraCaja, seguirCobro, type CobroNave } from "@/lib/supabase/nave";
import { error, esUuid, usuarioNave } from "../../../acceso";

export const maxDuration = 30;

export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!esUuid(id)) return error("cobro inválido");
  const db = clienteServidor();
  const { data } = await db.from("nave_cobros").select("*").eq("id", id).maybeSingle();
  const c = data as CobroNave | null;
  if (!c) return error("cobro no encontrado", 404);
  if (c.ambiente !== "sandbox") return error("solo se puede simular en la caja de prueba", 403);
  const a = await usuarioNave(true); // caja de prueba: solo dueños
  if (a instanceof NextResponse) return a;
  if (c.estado !== "pendiente" || !c.payment_request_id) return error("ese cobro ya no está esperando el pago", 409);
  try { await simularPagoSandbox(c.payment_request_id, Number(c.monto)); }
  catch (e) { return error((e as Error).message, 502); }
  await new Promise((ok) => setTimeout(ok, 1500));
  const act = await seguirCobro(db, id);
  return act ? NextResponse.json(paraCaja(act)) : error("cobro no encontrado", 404);
}
