// Padrón de ARCA (servicio "Consulta de Constancia de Inscripción", ws_sr_constancia_inscripcion):
// con un CUIT devuelve el nombre o razón social y la condición frente al IVA.
import type { Ambiente } from "./config";
import { escaparXml, llamarSoap } from "./soap";

export const SERVICIO_PADRON = "ws_sr_constancia_inscripcion";
export const URL_PADRON: Record<Ambiente, string> = {
  produccion: "https://aws.afip.gov.ar/sr-padron/webservices/personaServiceA5",
  homologacion: "https://awshomo.afip.gov.ar/sr-padron/webservices/personaServiceA5",
};

export interface PersonaPadron { nombre: string; condIva: number; tipo: string | null }

export function xmlGetPersona(c: { cuit: string; token: string; sign: string }, idPersona: string): string {
  return `<a5:getPersona_v2 xmlns:a5="http://a5.soap.ws.server.puc.sr/"><token>${escaparXml(c.token)}</token><sign>${escaparXml(c.sign)}</sign>` +
    `<cuitRepresentada>${c.cuit}</cuitRepresentada><idPersona>${idPersona}</idPersona></a5:getPersona_v2>`;
}

const lista = <T,>(x: T | T[] | undefined): T[] => (x === undefined ? [] : Array.isArray(x) ? x : [x]);

/** Interpreta la respuesta: nombre y condición IVA (6 monotributo, 1 responsable inscripto, 4 exento, 5 resto). */
export function leerPersona(body: Record<string, unknown>): PersonaPadron {
  const r = (body.getPersona_v2Response as { personaReturn?: Record<string, unknown> } | undefined)?.personaReturn;
  if (!r) throw new Error("ARCA no devolvió datos de esa persona.");
  const err = r.errorConstancia as { error?: string | string[] } | undefined;
  const g = r.datosGenerales as { razonSocial?: string; apellido?: string; nombre?: string; tipoPersona?: string } | undefined;
  if (!g) throw new Error(lista(err?.error).join(" ") || "ARCA no encontró ese CUIT.");
  const nombre = g.razonSocial?.trim() || [g.apellido, g.nombre].filter(Boolean).join(" ").trim();
  const impuestos = lista((r.datosRegimenGeneral as { impuesto?: { idImpuesto?: string } | { idImpuesto?: string }[] } | undefined)?.impuesto).map((i) => String(i.idImpuesto));
  const condIva = r.datosMonotributo ? 6 : impuestos.includes("30") ? 1 : impuestos.includes("32") ? 4 : 5;
  return { nombre, condIva, tipo: g.tipoPersona ?? null };
}

export async function consultarPersona(
  ambiente: Ambiente, c: { cuit: string; token: string; sign: string }, idPersona: string,
): Promise<PersonaPadron> {
  return leerPersona(await llamarSoap(URL_PADRON[ambiente], "", xmlGetPersona(c, idPersona)));
}

/** Dígito verificador de un CUIT/CUIL armado con prefijo + DNI (10 dígitos). */
function digitoCuit(base: string): number {
  const pesos = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  const resto = 11 - (pesos.reduce((s, p, i) => s + p * Number(base[i]), 0) % 11);
  return resto === 11 ? 0 : resto === 10 ? 9 : resto;
}

/** Los CUIL posibles de un DNI: prefijos 20/27 (y 23/24 cuando el verificador da 10). El padrón dice cuál existe. */
export function cuilesPosibles(dni: string): string[] {
  const d = dni.replace(/\D/g, "").padStart(8, "0");
  if (d.length !== 8) return [];
  return ["20", "27", "23", "24"].map((pre) => `${pre}${d}${digitoCuit(pre + d)}`);
}

/**
 * Busca a una persona por DNI probando sus CUIL posibles. Si aparece más de una, no elige:
 * devuelve null y el nombre se completa a mano.
 */
export async function consultarPorDni(
  ambiente: Ambiente, c: { cuit: string; token: string; sign: string }, dni: string,
): Promise<PersonaPadron | null> {
  const r = await Promise.allSettled(cuilesPosibles(dni).map((id) => consultarPersona(ambiente, c, id)));
  const halladas = r.flatMap((x) => (x.status === "fulfilled" && x.value.nombre ? [x.value] : []));
  const distintas = new Set(halladas.map((h) => h.nombre));
  return distintas.size === 1 ? halladas[0] : null;
}
