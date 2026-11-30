// Consulta del padrón de ARCA con la cuenta que factura el efectivo (la de Martín).
import type { SupabaseClient } from "@supabase/supabase-js";
import { consultarPersona, consultarPorDni, SERVICIO_PADRON, type PersonaPadron } from "../arca/padron";
import { pedirTicket, type Ticket } from "../arca/wsaa";
import type { Ambiente } from "../arca/config";
import { descifrar } from "../secretos";

/** Busca por CUIT (11 números) o por DNI (7 u 8 números). */
export async function buscarCuit(db: SupabaseClient, documento: string, usuarioSesionId: string): Promise<PersonaPadron> {
  const { data: aj } = await db.from("ajustes").select("valor").eq("clave", "emisor_efectivo").maybeSingle();
  const usuarioId = aj?.valor ?? usuarioSesionId;
  const [{ data: e }, { data: s }] = await Promise.all([
    db.from("emisores").select("cuit").eq("usuario_id", usuarioId).maybeSingle(),
    db.from("secretos").select("clave_privada, certificado_real, certificado_prueba").eq("usuario_id", usuarioId).maybeSingle(),
  ]);
  if (!e || !s?.clave_privada) throw new Error("La cuenta de ARCA todavía no está configurada.");
  // La consulta del padrón no emite nada: se usa el certificado real si existe
  const ambiente: Ambiente = s.certificado_real ? "produccion" : "homologacion";
  const cert = s.certificado_real ?? s.certificado_prueba;
  if (!cert) throw new Error("Falta el certificado de ARCA.");

  const claveTicket = `${ambiente}:padron`; // el ticket de cada servicio es distinto: se guarda aparte del de facturación
  const { data: g } = await db.from("tickets_arca").select("token, sign, vence").eq("usuario_id", usuarioId).eq("ambiente", claveTicket).maybeSingle();
  let ticket: Ticket | null = g && new Date(g.vence).getTime() - Date.now() > 10 * 60_000 ? { token: g.token, sign: g.sign, vence: g.vence } : null;
  if (!ticket) {
    ticket = await pedirTicket(ambiente, descifrar(cert), descifrar(s.clave_privada), SERVICIO_PADRON);
    await db.from("tickets_arca").upsert({ usuario_id: usuarioId, ambiente: claveTicket, ...ticket });
  }
  const cred = { cuit: e.cuit, token: ticket.token, sign: ticket.sign };
  if (documento.length === 11) return consultarPersona(ambiente, cred, documento);
  const p = await consultarPorDni(ambiente, cred, documento);
  if (!p) throw new Error("No encontré una persona única con ese DNI en ARCA.");
  return { ...p, condIva: 5 }; // con DNI la factura va como consumidor final
}
