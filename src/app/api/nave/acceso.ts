// Quién puede usar los cobros de Nave desde la caja: cualquier usuario activo en la caja real;
// la caja de prueba (sandbox) solo Martín y Sofi.
import { NextResponse } from "next/server";
import { perfilDe, usuarioDeLaSesion, type Usuario } from "@/lib/supabase/sesion";

export async function usuarioNave(prueba: boolean): Promise<{ u: Usuario; duenio: boolean } | NextResponse> {
  const u = await usuarioDeLaSesion();
  if (!u) return NextResponse.json({ error: "sin sesión" }, { status: 401 });
  const p = await perfilDe(u.id);
  if (!p.activo) return NextResponse.json({ error: "usuario dado de baja" }, { status: 403 });
  const duenio = p.rol === "duenio";
  if (prueba && !duenio) return NextResponse.json({ error: "la caja de prueba es solo para Martín y Sofi" }, { status: 403 });
  return { u, duenio };
}

export const esUuid = (x: unknown): x is string => typeof x === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
export const error = (texto: string, status = 400) => NextResponse.json({ error: texto }, { status });
