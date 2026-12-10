// Avisos de pagos DE PRUEBA de Nave (sandbox). No requiere sesión: Nave llama directo.
// Del aviso solo se usa el payment_id; el pago se confirma consultándolo a Nave (ver recibirAviso).
import { NextResponse } from "next/server";
import { clienteServidor } from "@/lib/supabase/almacen";
import { recibirAviso } from "@/lib/supabase/nave";

export const maxDuration = 30;

export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  const ok = await recibirAviso(clienteServidor(), "sandbox", body);
  return ok ? NextResponse.json({ ok: true }) : NextResponse.json({ ok: false }, { status: 503 });
}
