import { describe, expect, it } from "vitest";
import { armarVenta, armarVentaCambioCuenta, validarVenta, type CambioEnCurso, type ItemCarrito } from "@/lib/caja";
import { cruzarPagos, resumenTurno } from "@/lib/cierre";
import { calcularDescuentoCC, pctEfectivoCC } from "@/lib/cc-descuento";

const items: ItemCarrito[] = [
  { producto_id: "11111111-1111-1111-1111-111111111111", barcode: "1", sku: "A", nombre: "Plato", cantidad: 2, lista: 30000, efectivo: 25500 },
];
const ID = "33333333-3333-3333-3333-333333333333";
const CLI = "44444444-4444-4444-4444-444444444444";
const ORIG = "55555555-5555-5555-5555-555555555555";

describe("cuenta corriente", () => {
  it("vende a precio de lista y exige la clienta", () => {
    const v = { ...armarVenta(items, "cuenta", 1, "t", null, ID), cliente_cc_id: CLI };
    expect(v.total).toBe(60000);
    expect(validarVenta(v)).toBeNull();
    expect(validarVenta({ ...v, cliente_cc_id: undefined })).toMatch(/clienta/);
    expect(validarVenta({ ...armarVenta(items, "efectivo", 1, "t", null, ID), cliente_cc_id: CLI })).toMatch(/inválida/);
  });
  it("en un cambio lo devuelto se descuenta de la cuenta (total negativo)", () => {
    const c: CambioEnCurso = { venta_id: ORIG, codigo: "55555555", medio_precio: "cuenta", cliente_cc: { id: CLI, nombre: "Ana" },
      devoluciones: [{ producto_id: items[0].producto_id, barcode: "1", sku: "A", nombre: "Plato", cantidad: 1, precio: 30000 }] };
    const soloDevuelve = armarVentaCambioCuenta([], c, CLI, 1, "t", ID);
    expect(soloDevuelve.total).toBe(-30000);
    expect(soloDevuelve.medio_pago).toBe("cuenta");
    expect(validarVenta(soloDevuelve)).toBeNull();
    const conNuevo = armarVentaCambioCuenta([{ ...items[0], cantidad: 1, lista: 45000 }], c, CLI, 1, "t", ID);
    expect(conNuevo.total).toBe(15000);
    expect(validarVenta(conNuevo)).toBeNull();
  });
  it("una venta normal no puede tener total negativo", () => {
    const v = armarVenta(items, "efectivo", 1, "t", null, ID);
    expect(validarVenta({ ...v, total: -1 })).not.toBeNull();
  });
  it("no es efectivo esperado en el cierre ni se cruza con Mercado Pago", () => {
    const venta = { id: ID, creada_en: "2026-11-06T13:00:00Z", medio_pago: "cuenta" as const, total: 60000 };
    const r = resumenTurno(10000, [venta], []);
    expect(r.porMedio.cuenta.total).toBe(60000);
    expect(r.efectivoEsperado).toBe(10000);
    expect(cruzarPagos([venta], []).ventasSinCobro).toHaveLength(0);
  });
});

describe("descuento por pagar a tiempo una cuenta corriente", () => {
  const hoy = new Date("2026-11-28T15:00:00Z");
  const hace = (dias: number) => new Date(hoy.getTime() - dias * 86400000).toISOString();
  const base = { debe: 100000, deudaDesde: hace(5), ahora: hoy };

  it("efectivo: 15% — entra el 85% y la cuenta se cancela completa", () => {
    const r = calcularDescuentoCC({ ...base, monto: 100000, medio: "efectivo" });
    expect(r.error).toBeUndefined();
    expect(r.descuento).toBe(15000);
    expect(r.cobrado).toBe(85000);
  });
  it("transferencia, débito y crédito en un pago: 10%", () => {
    for (const medio of ["transferencia", "debito", "credito"]) {
      const r = calcularDescuentoCC({ ...base, monto: 100000, medio });
      expect(r.descuento).toBe(10000);
      expect(r.cobrado).toBe(90000);
    }
  });
  it("cuotas y QR no tienen descuento", () => {
    for (const medio of ["cuotas", "qr"]) {
      const r = calcularDescuentoCC({ ...base, monto: 100000, medio });
      expect(r.error).toMatch(/no tiene descuento/);
      expect(r.descuento).toBe(0);
      expect(r.cobrado).toBe(100000);
    }
  });
  it("vale hasta 30 días desde que empezó la deuda; después, precio de lista", () => {
    expect(calcularDescuentoCC({ ...base, deudaDesde: hace(29), monto: 50000, medio: "efectivo" }).descuento).toBe(7500);
    expect(calcularDescuentoCC({ ...base, deudaDesde: hace(30), monto: 50000, medio: "efectivo" }).error).toBeUndefined();
    const tarde = calcularDescuentoCC({ ...base, deudaDesde: hace(31), monto: 50000, medio: "efectivo" });
    expect(tarde.error).toMatch(/30 días/);
    expect(tarde.cobrado).toBe(50000);
  });
  it("pago parcial: el descuento es sobre lo que cancela", () => {
    const r = calcularDescuentoCC({ ...base, monto: 40000, medio: "transferencia" });
    expect(r.descuento).toBe(4000);
    expect(r.cobrado).toBe(36000);
  });
  it("no se descuenta más de lo que se debe, ni sin deuda", () => {
    expect(calcularDescuentoCC({ ...base, monto: 120000, medio: "efectivo" }).error).toMatch(/solo sobre lo que se debe/);
    expect(calcularDescuentoCC({ ...base, debe: 0, deudaDesde: null, monto: 1000, medio: "efectivo" }).error).toMatch(/no tiene deuda/);
  });
  it("el descuento se redondea al peso", () => {
    expect(calcularDescuentoCC({ ...base, monto: 33333, medio: "efectivo" }).descuento).toBe(5000); // 4999,95
  });
});

describe("descuento en efectivo con productos de Navidad", () => {
  const hoy = new Date("2026-11-28T15:00:00Z");
  const base = { debe: 100000, deudaDesde: new Date(hoy.getTime() - 3 * 86400000).toISOString(), ahora: hoy };

  it("sin Navidad es 15%; todo Navidad es 20%", () => {
    expect(pctEfectivoCC([{ sku: "HA32-GRI", total: 50000 }])).toBe(0.15);
    expect(pctEfectivoCC([{ sku: "NAV26129917", total: 16000 }, { sku: "nav26500011", total: 6400 }])).toBeCloseTo(0.2, 10);
    expect(pctEfectivoCC([])).toBe(0.15);
  });
  it("mezcla: se pondera por el importe (mitad Navidad = 17,5%)", () => {
    expect(pctEfectivoCC([{ sku: "NAV26129917", total: 30000 }, { sku: "Cam1109", total: 30000 }])).toBeCloseTo(0.175, 10);
  });
  it("el pago en efectivo usa el porcentaje de la cuenta", () => {
    const r = calcularDescuentoCC({ ...base, monto: 100000, medio: "efectivo", pctEfectivo: 0.2 });
    expect(r.descuento).toBe(20000);
    expect(r.cobrado).toBe(80000);
  });
  it("transferencia sigue en 10% aunque tenga Navidad", () => {
    expect(calcularDescuentoCC({ ...base, monto: 100000, medio: "transferencia", pctEfectivo: 0.2 }).descuento).toBe(10000);
  });
});
