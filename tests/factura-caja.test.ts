import { describe, expect, it } from "vitest";
import { armarDetalle, armarReceptor, cuitValido, motivoNoFacturable, partesAVerificar } from "../src/lib/factura-caja";

describe("cuitValido", () => {
  it("acepta CUITs con verificador correcto y rechaza los demás", () => {
    expect(cuitValido("20-12345678-6")).toBe(true);
    expect(cuitValido("30711558614")).toBe(false);
    expect(cuitValido("2012345678")).toBe(false);
  });
});

describe("armarReceptor", () => {
  it("sin documento es consumidor final", () => {
    expect(armarReceptor({}).receptor).toEqual({ docTipo: 99, docNro: "0", condIva: 5, nombre: null });
  });
  it("DNI siempre consumidor final", () => {
    const r = armarReceptor({ documento: "30.123.456", condicion_iva: 1, nombre: " Ana " }).receptor!;
    expect(r).toMatchObject({ docTipo: 96, docNro: "30123456", condIva: 5, nombre: "Ana" });
  });
  it("CUIT valido con condicion elegida", () => {
    expect(armarReceptor({ documento: "20-12345678-6", condicion_iva: 1 }).receptor).toMatchObject({ docTipo: 80, condIva: 1 });
  });
  it("rechaza CUIT mal escrito, letras y largos raros", () => {
    expect(armarReceptor({ documento: "20123456789" }).error).toMatch(/CUIT/);
    expect(armarReceptor({ documento: "abc" }).error).toBeTruthy();
    expect(armarReceptor({ documento: "12345" }).error).toBeTruthy();
  });
});

describe("armarDetalle", () => {
  it("deja los productos con su precio unitario", () => {
    const d = armarDetalle([{ nombre: "Vaso", cantidad: 2, precio_unitario: 1000, total: 2000 }], 2000);
    expect(d).toEqual([{ nombre: "Vaso", cantidad: 2, precio_unitario: 1000, total: 2000 }]);
  });
  it("agrega un ajuste cuando se cobró menos que la lista", () => {
    const d = armarDetalle([{ nombre: "Vaso", cantidad: 2, precio_unitario: 1000, total: 2000 }], 1800);
    expect(d.at(-1)).toMatchObject({ total: -200 });
    expect(d.reduce((s, l) => s + l.total, 0)).toBe(1800);
  });
  it("sin productos usa una línea única", () => {
    expect(armarDetalle([], 500)).toEqual([{ nombre: "Venta de mercadería", cantidad: 1, precio_unitario: 500, total: 500 }]);
  });
});

describe("motivoNoFacturable / partesAVerificar", () => {
  it("efectivo y transferencia se pueden facturar", () => {
    expect(motivoNoFacturable({ medio_pago: "efectivo", total: 100 })).toBeNull();
    expect(motivoNoFacturable({ medio_pago: "transferencia", total: 100 })).toBeNull();
  });
  it("cuenta corriente, gift card, anulada y devoluciones no", () => {
    expect(motivoNoFacturable({ medio_pago: "cuenta", total: 100 })).toMatch(/cuenta corriente/);
    expect(motivoNoFacturable({ medio_pago: "giftcard", total: 100 })).toMatch(/gift/);
    expect(motivoNoFacturable({ medio_pago: "efectivo", total: 100, anulada: true })).toMatch(/anulada/);
    expect(motivoNoFacturable({ medio_pago: "efectivo", total: -100 })).toBeTruthy();
  });
  it("pago dividido: solo se verifica lo que no es efectivo", () => {
    const v = { medio_pago: "efectivo", total: 300, pagos: [{ medio: "efectivo", monto: 100 }, { medio: "transferencia", monto: 200 }] };
    expect(partesAVerificar(v)).toEqual([{ medio: "transferencia", monto: 200 }]);
  });
});
