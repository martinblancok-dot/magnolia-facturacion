// Cobros con el QR físico de Nave (Galicia).
// La caja carga el monto de la venta en el QR del mostrador ("intención de pago"); el cliente lo escanea y paga
// desde su app. Nave avisa a /api/nave/notificaciones y el servidor SIEMPRE confirma el pago consultándolo a Nave.
// Documentación: Nave Developers → Cobros presenciales → QR.
// Las claves viven solo en el servidor (variables de Vercel). Este archivo no se usa en el navegador.

export type AmbienteNave = "sandbox" | "produccion";
export type MedioNave = "debito" | "credito" | "cuotas";
export const MEDIOS_NAVE: MedioNave[] = ["debito", "credito", "cuotas"];

/** Cuánto tiempo queda cargado el monto en el QR (segundos). */
export const DURACION_COBRO = 300;

// La autenticación de Nave figura con dos direcciones (…/b2b/m2ms y …/b2b/m2msPrivate) según la guía:
// el sandbox usa m2ms en el escenario de prueba y el plugin oficial; se prueba la principal y, si falla, la otra.
const URLS: Record<AmbienteNave, { auth: string[]; api: string }> = {
  sandbox: {
    auth: ["https://homoservices.apinaranja.com/security-ms/api/security/auth0/b2b/m2ms", "https://homoservices.apinaranja.com/security-ms/api/security/auth0/b2b/m2msPrivate"],
    api: "https://api-sandbox.ranty.io/integrations",
  },
  produccion: {
    auth: ["https://services.apinaranja.com/security-ms/api/security/auth0/b2b/m2msPrivate", "https://services.apinaranja.com/security-ms/api/security/auth0/b2b/m2ms"],
    api: "https://api.ranty.io/integrations",
  },
};

export interface ConfigNave { clientId: string; clientSecret: string; audience: string; posId: string }

/** Credenciales del ambiente (sandbox: NAVE_SANDBOX_*, producción: NAVE_PROD_*). null si faltan. */
export function configNave(amb: AmbienteNave, env: Record<string, string | undefined> = process.env): ConfigNave | null {
  const p = amb === "sandbox" ? "NAVE_SANDBOX_" : "NAVE_PROD_";
  // Sin espacios ni comillas alrededor, por si se pegaron al cargarlas en Vercel
  const limpio = (v: string | undefined) => v?.trim().replace(/^["'“”]+|["'“”]+$/g, "").trim() || undefined;
  const c = { clientId: limpio(env[`${p}CLIENT_ID`]), clientSecret: limpio(env[`${p}CLIENT_SECRET`]), audience: limpio(env[`${p}AUDIENCE`]), posId: limpio(env[`${p}POS_ID`]) };
  return c.clientId && c.clientSecret && c.audience && c.posId ? (c as ConfigNave) : null;
}

/** Ids que nos manda Nave (uuid u otros códigos): solo letras, números y guiones, para armar URLs sin sorpresas. */
export const idNaveValido = (s: unknown): s is string => typeof s === "string" && /^[A-Za-z0-9-]{6,64}$/.test(s);

const dosDecimales = (n: number) => (Math.round(n * 100) / 100).toFixed(2);

// ---------- Leer lo que devuelve Nave ----------

export type EstadoPago = "aprobado" | "rechazado" | "cancelado" | "devuelto" | "pendiente";
export type MetodoReal = "dinero_en_cuenta" | "debito" | "credito";

export interface PagoNave {
  id: string;
  externalId: string | null;
  paymentRequestId: string | null;
  estado: EstadoPago;
  motivo: string | null;
  monto: number | null;
  posId: string | null;
  metodo: MetodoReal | null;
  cuotas: number | null;
  billetera: string | null;
  docTipo: string | null;
  docNro: string | null;
  nombre: string | null;
}

type Obj = Record<string, unknown>;
const o = (x: unknown): Obj => (x && typeof x === "object" ? (x as Obj) : {});
const s = (x: unknown) => (typeof x === "string" && x.trim() ? x.trim() : null);

/** Traduce la respuesta de GET /payments/{id} a lo que usa el sistema. */
export function leerPago(raw: unknown): PagoNave {
  const p = o(raw);
  const st = String(o(p.status).name ?? "").toUpperCase();
  const estado: EstadoPago = st === "APPROVED" ? "aprobado" : st === "REJECTED" ? "rechazado" : st === "CANCELLED" ? "cancelado" : st === "REFUNDED" ? "devuelto" : "pendiente";
  const pm = o(p.payment_method);
  const tipo = String(pm.type ?? "");
  const tarjeta = String(pm.card_type ?? "").toUpperCase();
  const metodo: MetodoReal | null = tipo === "transfer_payment" ? "dinero_en_cuenta"
    : tipo === "card_payment" ? (tarjeta === "DEBIT" ? "debito" : tarjeta === "CREDIT" ? "credito" : null) : null;
  const cuotasRaw = Number(o(pm.installment_plan).installments);
  const cuotas = metodo === "credito" ? (cuotasRaw > 0 ? cuotasRaw : 1) : metodo ? 1 : null;
  const trx = Array.isArray(p.transactions) ? o(p.transactions.find((t) => o(t).transaction_type !== "CANCEL") ?? p.transactions[0]) : {};
  const montoTx = Number(o(trx.total_amount).value ?? o(trx.amount).value);
  const montoDisp = Number(o(p.available_balance).value);
  const buyer = o(p.buyer);
  return {
    id: String(p.id ?? ""),
    externalId: s(p.external_payment_id),
    paymentRequestId: s(p.payment_request_id),
    estado,
    motivo: s(o(p.status).reason_name) ?? s(o(p.status).reason_code),
    monto: Number.isFinite(montoTx) ? montoTx : Number.isFinite(montoDisp) ? montoDisp : null,
    posId: s(o(p.seller).pos_id),
    metodo,
    cuotas,
    billetera: s(pm.wallet_name) ?? s(o(p.wallet).name),
    docTipo: s(buyer.doc_type) ?? s(pm.card_holder_doc_type),
    docNro: s(buyer.doc_number) ?? s(pm.card_holder_doc_number) ?? s(pm.tax_id),
    nombre: s(buyer.name) ?? s(pm.card_holder_name),
  };
}

export type EstadoIntencion = "pendiente" | "procesando" | "aprobado" | "rechazado" | "vencido" | "cancelado";

/** Estado de una intención de pago (GET /payment_requests/{id}) y los pagos que tuvo. */
export function leerIntencion(raw: unknown): { estado: EstadoIntencion; pagos: { id: string; estado: string }[] } {
  const p = o(raw);
  const st = String(o(p.status).name ?? "").toUpperCase();
  const estado: EstadoIntencion = st === "SUCCESS_PROCESSED" ? "aprobado" : st === "FAILURE_PROCESSED" ? "rechazado" : st === "EXPIRED" ? "vencido"
    : st === "DISABLED" || st === "BLOCKED" ? "cancelado" : st === "PROCESSED" ? "procesando" : "pendiente";
  const lista = Array.isArray(o(p.payment_attempts).payments) ? (o(p.payment_attempts).payments as unknown[]) : [];
  return { estado, pagos: lista.map((x) => ({ id: String(o(x).payment_id ?? ""), estado: String(o(x).status ?? "").toUpperCase() })).filter((x) => idNaveValido(x.id)) };
}

// ---------- Pagó distinto de lo elegido ----------

export const nombreMetodo = (m: MetodoReal | null, cuotas: number | null) =>
  m === "dinero_en_cuenta" ? "dinero en cuenta" : m === "debito" ? "débito" : m === "credito" ? (cuotas && cuotas > 1 ? `crédito en ${cuotas} cuotas` : "crédito en un pago") : "un medio desconocido";

/**
 * ¿El cliente pagó como se eligió en la caja? Débito y crédito en un pago llevan el 10%: se aceptan débito,
 * dinero en cuenta o crédito en 1 cuota. Si pagó en cuotas, le correspondía precio de lista → aviso.
 * Crédito en cuotas ya se cobró a precio de lista: cualquier forma de pago está bien.
 */
export function avisoMedio(elegido: MedioNave, p: Pick<PagoNave, "metodo" | "cuotas">): string | null {
  if (elegido === "cuotas") return null;
  if (p.metodo === "credito" && (p.cuotas ?? 1) > 1) return `Pagó con ${nombreMetodo(p.metodo, p.cuotas)}: correspondía precio de lista, no el 10% de descuento.`;
  return null;
}

/** El medio con el que queda registrada la venta según cómo pagó (para reportes y la factura). */
export function medioReal(elegido: MedioNave, p: Pick<PagoNave, "metodo" | "cuotas">): MedioNave {
  if (p.metodo === "credito") return (p.cuotas ?? 1) > 1 ? "cuotas" : elegido === "cuotas" ? "cuotas" : "credito";
  if (p.metodo === "debito" || p.metodo === "dinero_en_cuenta") return elegido === "cuotas" ? "cuotas" : "debito";
  return elegido;
}

// ---------- Llamadas a Nave ----------

const tokens = new Map<AmbienteNave, { token: string; vence: number }>();

async function pedir(url: string, init: RequestInit): Promise<Response> {
  // Nave recomienda reintentar: un reintento corto ante errores de red o 5xx
  for (let intento = 0; ; intento++) {
    try {
      const r = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000), cache: "no-store" });
      if (r.status >= 500 && intento === 0) { await new Promise((ok) => setTimeout(ok, 600)); continue; }
      return r;
    } catch (e) {
      if (intento === 0) { await new Promise((ok) => setTimeout(ok, 600)); continue; }
      throw e;
    }
  }
}

export class ErrorNave extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function token(amb: AmbienteNave, c: ConfigNave): Promise<string> {
  const t = tokens.get(amb);
  if (t && t.vence > Date.now() + 60_000) return t.token;
  let r: Response | null = null;
  const estados: number[] = [];
  for (const url of URLS[amb].auth) {
    r = await pedir(url, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_id: c.clientId.trim(), client_secret: c.clientSecret.trim(), audience: c.audience.trim() }),
    });
    if (r.ok) break;
    estados.push(r.status);
    // Solo al registro del servidor (nunca a la caja): ayuda a saber si es Nave caído, un bloqueo o credenciales
    const cuerpo = (await r.clone().text().catch(() => "")).replace(/\s+/g, " ").slice(0, 300);
    console.error(`nave: autenticación ${new URL(url).pathname.split("/").pop()} → ${r.status} ${r.headers.get("server") ?? ""} ${cuerpo}`);
  }
  if (!r || !r.ok) throw new ErrorNave(`Nave no aceptó las credenciales (${estados.join(", ")})`, r?.status ?? 502);
  const d = o(await r.json());
  const tk = s(d.access_token);
  if (!tk) throw new ErrorNave("Nave no devolvió el token de acceso", 502);
  tokens.set(amb, { token: tk, vence: Date.now() + (Number(d.expires_in) > 0 ? Number(d.expires_in) : 3600) * 1000 });
  return tk;
}

async function api(amb: AmbienteNave, c: ConfigNave, metodo: string, ruta: string, body?: unknown): Promise<unknown> {
  const call = async () => pedir(`${URLS[amb].api}${ruta}`, {
    method: metodo,
    headers: { Authorization: `Bearer ${await token(amb, c)}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let r = await call();
  if (r.status === 401) { tokens.delete(amb); r = await call(); }
  const texto = await r.text();
  if (!r.ok) throw new ErrorNave(`Nave respondió ${r.status}`, r.status); // sin el cuerpo: puede traer datos internos
  try { return texto ? JSON.parse(texto) : {}; } catch { return {}; }
}

/** Carga el monto en el QR físico. El id de nuestro cobro (uuid, 36 caracteres) viaja como external_payment_id. */
export async function crearCobroQR(amb: AmbienteNave, c: ConfigNave, x: { cobroId: string; monto: number; descripcion: string }): Promise<string> {
  const valor = dosDecimales(x.monto);
  const d = o(await api(amb, c, "POST", "/payment_requests/static_qr", {
    external_payment_id: x.cobroId,
    seller: { pos_id: c.posId },
    transactions: [{
      qr_amount: "close",
      amount: { currency: "ARS", value: valor },
      // Un solo renglón con el total: así coincide siempre aunque haya descuentos o promos
      products: [{ name: "Compra en Magnolia", description: x.descripcion.slice(0, 120) || "Compra", quantity: 1, unit_price: { currency: "ARS", value: valor } }],
    }],
    duration_time: DURACION_COBRO,
  }));
  const id = s(d.id);
  if (!idNaveValido(id)) throw new ErrorNave("Nave no devolvió el id del cobro", 502);
  return id;
}

export const consultarIntencion = async (amb: AmbienteNave, c: ConfigNave, id: string) => leerIntencion(await api(amb, c, "GET", `/payment_requests/${id}`));
export const consultarPago = async (amb: AmbienteNave, c: ConfigNave, id: string) => leerPago(await api(amb, c, "GET", `/payments/${id}`));
export const cancelarIntencion = async (amb: AmbienteNave, c: ConfigNave, id: string) => { await api(amb, c, "DELETE", `/payment_requests/${id}`); };
/** Anula (primeras 24 h) o devuelve el pago completo: Nave decide cuál según la liquidación. */
export const devolverPago = async (amb: AmbienteNave, c: ConfigNave, id: string) => leerPago(await api(amb, c, "POST", `/payments/${id}/refunds`));

/** Solo sandbox: simula que el cliente pagó con transferencia (simulador de Nave para probar sin QR real). */
export async function simularPagoSandbox(paymentRequestId: string, monto: number): Promise<void> {
  if (!idNaveValido(paymentRequestId)) throw new ErrorNave("cobro inválido", 400);
  for (const gateway of ["nxranty", "coelsa"]) { // la documentación sugiere probar con el otro si uno falla
    const r = await pedir("https://api-sandbox.ranty.io/qrtools/transfer_payment/simulation/payment", {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ payment_request: paymentRequestId, config: { paymentAmount: dosDecimales(monto), gateway } }),
    });
    if (r.ok) return;
  }
  throw new ErrorNave("El simulador de Nave no respondió", 502);
}
