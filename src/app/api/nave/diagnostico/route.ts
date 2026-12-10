// Solo dueños: ¿llegan los servidores (Vercel) a Nave? Prueba la autenticación de sandbox y producción
// con credenciales inventadas: si Nave contesta "no autorizado", hay conexión; si contesta 503 de Cloudflare, nos bloquea.
import { NextResponse } from "next/server";
import { perfilDe, usuarioDeLaSesion } from "@/lib/supabase/sesion";

const URLS = [
  "https://homoservices.apinaranja.com/security-ms/api/security/auth0/b2b/m2ms",
  "https://homoservices.apinaranja.com/security-ms/api/security/auth0/b2b/m2msPrivate",
  "https://services.apinaranja.com/security-ms/api/security/auth0/b2b/m2msPrivate",
  "https://api-sandbox.ranty.io/integrations/payment_requests/00000000-0000-0000-0000-000000000000",
  "https://api.ranty.io/integrations/payment_requests/00000000-0000-0000-0000-000000000000",
];

export async function GET() {
  const u = await usuarioDeLaSesion();
  if (!u || (await perfilDe(u.id)).rol !== "duenio") return NextResponse.json({ error: "solo dueños" }, { status: 403 });
  const resultados = await Promise.all(URLS.map(async (url) => {
    const esAuth = url.includes("security-ms");
    try {
      const r = await fetch(url, {
        method: esAuth ? "POST" : "GET", headers: { "Content-Type": "application/json" }, cache: "no-store", signal: AbortSignal.timeout(10_000),
        body: esAuth ? JSON.stringify({ client_id: "prueba", client_secret: "prueba", audience: "prueba" }) : undefined,
      });
      const texto = (await r.text()).replace(/\s+/g, " ").slice(0, 120);
      return { url: url.replace(/^https:\/\//, ""), estado: r.status, servidor: r.headers.get("server"), respuesta: texto };
    } catch (e) {
      return { url: url.replace(/^https:\/\//, ""), estado: 0, servidor: null, respuesta: (e as Error).message };
    }
  }));
  return NextResponse.json({ region: process.env.VERCEL_REGION ?? null, resultados });
}
