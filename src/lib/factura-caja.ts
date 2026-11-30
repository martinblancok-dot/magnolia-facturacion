// Facturar a mano desde la caja: validación del cliente, detalle de lo vendido y reglas de cada medio de pago.
// Son funciones puras (se prueban solas); el servidor las usa en src/lib/supabase/factura-caja.ts.
import { partesPago, type MedioPago } from "./caja";
import { CONDICIONES_IVA_RECEPTOR, COND_IVA_CONSUMIDOR_FINAL, DOC_CUIT, DOC_DNI, DOC_SIN_IDENTIFICAR } from "./arca/config";

export interface Receptor {
  docTipo: number; // 99 sin identificar, 96 DNI, 80 CUIT
  docNro: string;
  condIva: number;
  nombre: string | null;
}

export interface LineaDetalle { nombre: string; cantidad: number; precio_unitario: number; total: number }

const r2 = (n: number) => Math.round(n * 100) / 100;

/** CUIT/CUIL de 11 dígitos con su dígito verificador. */
export function cuitValido(texto: string): boolean {
  const c = texto.replace(/\D/g, "");
  if (c.length !== 11) return false;
  const pesos = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  const suma = pesos.reduce((s, p, i) => s + p * Number(c[i]), 0);
  const resto = 11 - (suma % 11);
  const dv = resto === 11 ? 0 : resto === 10 ? 9 : resto;
  return dv === Number(c[10]);
}

/**
 * Arma el cliente de la factura. Sin documento → consumidor final. 11 dígitos → CUIT (se controla el verificador).
 * 7 u 8 dígitos → DNI. La condición frente al IVA se elige solo para CUIT; con DNI es siempre consumidor final.
 */
export function armarReceptor(b: { documento?: string | null; condicion_iva?: number | null; nombre?: string | null }): { receptor?: Receptor; error?: string } {
  const doc = (b.documento ?? "").replace(/[\s.\-]/g, "");
  const nombre = (b.nombre ?? "").trim().slice(0, 80) || null;
  if (!doc) return { receptor: { docTipo: DOC_SIN_IDENTIFICAR, docNro: "0", condIva: COND_IVA_CONSUMIDOR_FINAL, nombre } };
  if (!/^\d+$/.test(doc)) return { error: "El CUIT o DNI tiene que tener solo números." };
  if (doc.length === 11) {
    if (!cuitValido(doc)) return { error: "Ese CUIT no es válido, revisá los números." };
    const cond = Number(b.condicion_iva ?? COND_IVA_CONSUMIDOR_FINAL);
    if (!CONDICIONES_IVA_RECEPTOR[cond]) return { error: "Elegí la condición frente al IVA del cliente." };
    return { receptor: { docTipo: DOC_CUIT, docNro: doc, condIva: cond, nombre } };
  }
  if (doc.length >= 7 && doc.length <= 8) return { receptor: { docTipo: DOC_DNI, docNro: doc, condIva: COND_IVA_CONSUMIDOR_FINAL, nombre } };
  return { error: "Escribí un CUIT (11 números) o un DNI (7 u 8 números), o dejalo vacío para consumidor final." };
}

/**
 * Detalle para la factura: cada producto con su precio unitario. Si lo cobrado no es la suma de los productos
 * (descuento por medio de pago, promo o recargo) se agrega una línea de ajuste para que el total cierre.
 */
export function armarDetalle(items: { nombre: string; cantidad: number | string; precio_unitario: number | string; total: number | string }[], totalCobrado: number): LineaDetalle[] {
  const lineas: LineaDetalle[] = items.map((i) => ({
    nombre: i.nombre, cantidad: Number(i.cantidad), precio_unitario: r2(Number(i.precio_unitario)), total: r2(Number(i.total)),
  }));
  const suma = r2(lineas.reduce((s, l) => s + l.total, 0));
  const dif = r2(totalCobrado - suma);
  if (lineas.length === 0) return [{ nombre: "Venta de mercadería", cantidad: 1, precio_unitario: r2(totalCobrado), total: r2(totalCobrado) }];
  if (Math.abs(dif) >= 0.01) lineas.push({ nombre: dif < 0 ? "Descuento por medio de pago / promoción" : "Ajuste", cantidad: 1, precio_unitario: dif, total: dif });
  return lineas;
}

const MEDIOS_FACTURABLES: MedioPago[] = ["efectivo", "transferencia", "debito", "credito", "cuotas", "qr"];

export interface VentaParaFacturar { medio_pago: string; total: number | string; anulada?: boolean; prueba?: boolean; pagos?: { medio: string; monto: number | string }[] | null }

/** ¿Se puede facturar esta venta? Devuelve el motivo si no. Cuenta corriente y gift cards se facturan en otro momento. */
export function motivoNoFacturable(v: VentaParaFacturar): string | null {
  if (v.anulada) return "La venta está anulada.";
  if (v.prueba) return "Es una venta de la caja de prueba.";
  if (!(Number(v.total) > 0)) return "Esta venta no tiene importe a facturar (cambio o devolución).";
  for (const p of partesPago(v)) {
    if (p.medio === ("cuenta" as MedioPago)) return "Una venta a cuenta corriente se factura cuando la clienta paga: facturá desde el pago.";
    if (!MEDIOS_FACTURABLES.includes(p.medio)) return "Las ventas pagadas con gift card o por cambio no se facturan desde acá.";
  }
  return null;
}

/** Las partes del pago que hay que verificar contra Mercado Pago antes de facturar (todo menos efectivo). */
export function partesAVerificar(v: VentaParaFacturar) {
  return partesPago(v).filter((p) => p.medio !== "efectivo");
}
