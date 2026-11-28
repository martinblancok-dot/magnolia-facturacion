// Descuento por pagar a tiempo una cuenta corriente.
// La venta a cuenta queda a precio de lista; al cobrar, si paga dentro del plazo, se descuenta como en una venta normal:
// efectivo 15% · transferencia, débito o crédito en un pago 10% · cuotas/QR sin descuento.
// Solo lo aplican Martín y Sofi (quien cobra la cuenta), y es opcional: se tilda al cobrar.

export const PLAZO_DESCUENTO_DIAS = 30;

const r2 = (n: number) => Math.round(n * 100) / 100;

/** Porcentaje de descuento según cómo paga (0 = ese medio no tiene descuento). */
export function pctDescuentoCC(medio: string): number {
  if (medio === "efectivo") return 0.15;
  if (medio === "transferencia" || medio === "debito" || medio === "credito") return 0.1;
  return 0;
}

const DIA = 24 * 60 * 60 * 1000;

/** Hasta cuándo vale el descuento: 30 días desde que empezó la deuda actual. */
export function vencimientoDescuento(deudaDesde: string | null): Date | null {
  return deudaDesde ? new Date(new Date(deudaDesde).getTime() + PLAZO_DESCUENTO_DIAS * DIA) : null;
}

export interface EntradaDescuentoCC {
  monto: number;              // deuda que cancela este pago (a precio de lista)
  medio: string;
  debe: number;               // lo que debe hoy
  deudaDesde: string | null;  // desde cuándo debe (la última vez que estuvo en cero)
  ahora?: Date;
}

export interface ResultadoDescuentoCC {
  descuento: number;          // plata que se perdona
  cobrado: number;            // plata que realmente entra (monto − descuento)
  pct: number;
  error?: string;             // por qué no se puede aplicar (cuando se pidió)
}

/** Calcula el descuento de un pago. Si no se puede aplicar devuelve descuento 0 y el motivo en `error`. */
export function calcularDescuentoCC(e: EntradaDescuentoCC): ResultadoDescuentoCC {
  const monto = r2(e.monto);
  const pct = pctDescuentoCC(e.medio);
  const sin = (error: string): ResultadoDescuentoCC => ({ descuento: 0, cobrado: monto, pct, error });
  if (!(monto > 0)) return sin("Poné cuánto paga.");
  if (pct === 0) return sin("Ese medio de pago no tiene descuento (solo efectivo, transferencia, débito o crédito en un pago).");
  if (!(e.debe > 0.5)) return sin("La cuenta no tiene deuda: no hay nada para descontar.");
  if (monto > e.debe + 0.5) return sin("El descuento es solo sobre lo que se debe: pagá la deuda y el resto como saldo a favor, sin descuento.");
  const vence = vencimientoDescuento(e.deudaDesde);
  const ahora = e.ahora ?? new Date();
  if (!vence || ahora.getTime() > vence.getTime()) return sin(`Pasaron más de ${PLAZO_DESCUENTO_DIAS} días desde que empezó la deuda: se cobra a precio de lista.`);
  const descuento = Math.round(monto * pct);
  return { descuento, cobrado: r2(monto - descuento), pct };
}
