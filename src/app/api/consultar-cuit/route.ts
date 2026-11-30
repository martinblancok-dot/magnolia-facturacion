// Busca un CUIT en el padrón de ARCA (nombre y condición frente al IVA) para completar el cuadro de Facturar.
import { NextResponse } from "next/server";
import { cuitValido } from "@/lib/factura-caja";
import { clienteServidor } from "@/lib/supabase/almacen";
import { buscarCuit } from "@/lib/supabase/padron";
import { perfilDe, usuarioDeLaSesion } from "@/lib/supabase/sesion";

export const maxDuration = 30;

export async function GET(req: Request) {
  const u = await usuarioDeLaSesion();
  if (!u || (await perfilDe(u.id)).rol !== "duenio") return NextResponse.json({ error: "Solo Martín y Sofi." }, { status: 403 });
  const cuit = (new URL(req.url).searchParams.get("cuit") ?? "").replace(/\D/g, "");
  if (cuit.length === 11 ? !cuitValido(cuit) : cuit.length < 7 || cuit.length > 8) return NextResponse.json({ error: "CUIT o DNI inválido." }, { status: 400 });
  try {
    const p = await buscarCuit(clienteServidor(), cuit, u.id);
    return NextResponse.json({ nombre: p.nombre, condicion_iva: p.condIva });
  } catch (e) { return NextResponse.json({ error: (e as Error).message }, { status: 400 }); }
}
