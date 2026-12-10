// ¿Está habilitado cobrar con Nave en esta caja? (caja de prueba → sandbox, caja real → producción)
import { NextResponse } from "next/server";
import { configNave } from "@/lib/nave";
import { ambienteDe } from "@/lib/supabase/nave";
import { usuarioNave } from "../acceso";

export async function GET(req: Request) {
  const prueba = new URL(req.url).searchParams.get("prueba") === "1";
  const a = await usuarioNave(prueba);
  if (a instanceof NextResponse) return NextResponse.json({ habilitado: false });
  return NextResponse.json({ habilitado: !!configNave(ambienteDe(prueba)) });
}
