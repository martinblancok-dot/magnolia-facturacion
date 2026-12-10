// Avisos de pagos REALES de Nave (producción). No requiere sesión: Nave llama directo.
// Del aviso solo se usa el payment_id; el pago se confirma consultándolo a Nave (ver recibirAviso).
import { NextResponse } from "next/server";
import { clienteServidor } from "@/lib/supabase/almacen";
import { recibirAviso } from "@/lib/supabase/nave";

export const maxDuration = 30;

export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  const ok = await recibirAviso(clienteServidor(), "produccion", body);
  // 200 = recibido (Nave no reintenta). 503 = no pudimos confirmarlo: que Nave vuelva a avisar.
  return ok ? NextResponse.json({ ok: true }) : NextResponse.json({ ok: false }, { status: 503 });
}
