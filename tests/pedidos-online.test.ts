import { describe, expect, it } from "vitest";
import { localesDeCaja, localDeRetiro, siguienteEstado } from "../src/lib/tiendanube-pedidos";

describe("caja única", () => {
  it("la caja que queda atiende también los pedidos que eran de Beauty", () => {
    expect(localesDeCaja(1)).toEqual([1, 2]);
    expect(localesDeCaja(2)).toEqual([]);
  });
});

describe("local de retiro", () => {
  it("reconoce cada local por nombre o dirección", () => {
    expect(localDeRetiro({ shipping_pickup_type: "pickup", shipping_option: "Retiro en Magnolia Beauty" })).toBe(2);
    expect(localDeRetiro({ shipping_pickup_type: "pickup", shipping_option: "Retiro en local", shipping_pickup_details: { name: "Local", address: { address: "San Martín", number: "1031" } } })).toBe(1);
    expect(localDeRetiro({ shipping_pickup_type: "pickup", shipping_option: "Magnolia Home & Deco" })).toBe(1);
  });
  it("si es envío no hay local de retiro", () => {
    expect(localDeRetiro({ shipping_pickup_type: "ship", shipping_option: "Correo Argentino" })).toBeNull();
  });
});

describe("estado del pedido", () => {
  const p = (x: Partial<{ cancelado: boolean; pagado: boolean; despachado: boolean }>) => ({ cancelado: false, pagado: false, despachado: false, ...x });
  it("espera el pago y después pasa a preparar", () => {
    expect(siguienteEstado(null, p({}))).toBe("pendiente_pago");
    expect(siguienteEstado("pendiente_pago", p({ pagado: true }))).toBe("a_preparar");
    expect(siguienteEstado(null, p({ pagado: true }))).toBe("a_preparar");
  });
  it("no pisa lo que ya hizo el local", () => {
    expect(siguienteEstado("preparado", p({ pagado: true }))).toBe("preparado");
    expect(siguienteEstado("entregado", p({ pagado: true }))).toBe("entregado");
  });
  it("cancelado y despachado desde Tiendanube", () => {
    expect(siguienteEstado("a_preparar", p({ cancelado: true }))).toBe("cancelado");
    expect(siguienteEstado("preparado", p({ pagado: true, despachado: true }))).toBe("entregado");
    expect(siguienteEstado("cancelado", p({ pagado: true }))).toBe("a_preparar");
  });
});
