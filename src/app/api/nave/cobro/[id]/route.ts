// GET: estado de un cobro de Nave (si sigue esperando, se le consulta a Nave). DELETE: cancelarlo.
import { NextResponse } from "next/server";
import { clienteServidor } from "@/lib/supabase/almacen";
import { cancelarCobro, paraCaja, seguirCobro, type CobroNave } from "@/lib/supabase/nave";
import { error, esUuid, usuarioNave } from "../../acceso";

export const maxDuration = 30;

async function permitido(id: string) {
  const db = clienteServidor();
  const { data } = await db.from("nave_cobros").select("ambiente").eq("id", id).maybeSingle();
  if (!data) return { db, r: error("cobro no encontrado", 404) };
  const a = await usuarioNave((data as Pick<CobroNave, "ambiente">).ambiente === "sandbox");
  return a instanceof NextResponse ? { db, r: a } : { db, r: null, a };
}

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!esUuid(id)) return error("cobro inválido");
  const { db, r } = await permitido(id);
  if (r) return r;
  const c = await seguirCobro(db, id);
  return c ? NextResponse.json(paraCaja(c)) : error("cobro no encontrado", 404);
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!esUuid(id)) return error("cobro inválido");
  const { db, r } = await permitido(id);
  if (r) return r;
  try {
    const c = await cancelarCobro(db, id);
    return c ? NextResponse.json(paraCaja(c)) : error("cobro no encontrado", 404);
  } catch (e) {
    return error((e as Error).message, 409);
  }
}
