import { describe, expect, it } from "vitest";
import { avisoMedio, configNave, idNaveValido, leerIntencion, leerPago, medioReal } from "../src/lib/nave";

// Ejemplos con la forma de la documentación de Nave (QR físico)
const pagoTransferencia = {
  id: "f3b007bf-437c-44c0-a540-4261e9942e62", external_payment_id: "c3fc0c5a-f8e2-4753-bac8-8b657bdd7d3e", payment_request_id: "79ddf627-b770-49cc-abb6-0b55447a9ebd",
  status: { name: "APPROVED", reason_code: "transaction_successful" },
  available_balance: { value: "100.00", currency: "ARS" },
  payment_method: { type: "transfer_payment", wallet_name: "mercado pago", tax_id: "27229641242" },
  transactions: [{ transaction_type: "PURCHASE", amount: { value: "100.00" }, total_amount: { value: "100.00" } }],
  seller: { pos_id: "0131f193-de88-4ecb-acb8-861e8036f568" },
  buyer: { doc_number: "27229641242", doc_type: "CUIT" },
};
const pagoTarjeta = (cardType: string, cuotas: number) => ({
  id: "11111111-1111-1111-1111-111111111111", external_payment_id: "22222222-2222-2222-2222-222222222222",
  status: { name: "APPROVED" },
  payment_method: { type: "card_payment", card_type: cardType, installment_plan: { installments: cuotas }, card_holder_name: "ANA PEREZ" },
  transactions: [{ transaction_type: "PURCHASE", total_amount: { value: "25.00" } }],
  seller: { pos_id: "99999999-9999-9999-9999-999999999999" },
});

describe("leerPago", () => {
  it("transferencia (dinero en cuenta) con billetera y CUIT del pagador", () => {
    const p = leerPago(pagoTransferencia);
    expect(p).toMatchObject({ estado: "aprobado", metodo: "dinero_en_cuenta", cuotas: 1, billetera: "mercado pago", monto: 100, docNro: "27229641242", docTipo: "CUIT",
      externalId: "c3fc0c5a-f8e2-4753-bac8-8b657bdd7d3e", paymentRequestId: "79ddf627-b770-49cc-abb6-0b55447a9ebd", posId: "0131f193-de88-4ecb-acb8-861e8036f568" });
  });
  it("tarjeta de débito y de crédito en cuotas", () => {
    expect(leerPago(pagoTarjeta("DEBIT", 1))).toMatchObject({ metodo: "debito", cuotas: 1, monto: 25, nombre: "ANA PEREZ" });
    expect(leerPago(pagoTarjeta("CREDIT", 3))).toMatchObject({ metodo: "credito", cuotas: 3 });
  });
  it("estados rechazado y devuelto", () => {
    expect(leerPago({ status: { name: "REJECTED", reason_name: "Fondos insuficientes" } })).toMatchObject({ estado: "rechazado", motivo: "Fondos insuficientes" });
    expect(leerPago({ status: { name: "REFUNDED" } }).estado).toBe("devuelto");
    expect(leerPago(null).estado).toBe("pendiente");
  });
});

describe("leerIntencion", () => {
  it("aprobada con sus pagos", () => {
    const i = leerIntencion({ status: { name: "SUCCESS_PROCESSED" }, payment_attempts: { attempts: 1, payments: [{ payment_id: "de759155-0904-4ada-afc2-05dc429d3d90", status: "APPROVED" }] } });
    expect(i).toEqual({ estado: "aprobado", pagos: [{ id: "de759155-0904-4ada-afc2-05dc429d3d90", estado: "APPROVED" }] });
  });
  it("vencida, pendiente y ids raros descartados", () => {
    expect(leerIntencion({ status: { name: "EXPIRED" } }).estado).toBe("vencido");
    expect(leerIntencion({ status: { name: "PENDING" } }).estado).toBe("pendiente");
    expect(leerIntencion({ status: { name: "PROCESSED" }, payment_attempts: { payments: [{ payment_id: "../../x", status: "APPROVED" }] } }).pagos).toEqual([]);
  });
});

describe("cómo pagó vs lo elegido", () => {
  it("débito o crédito en un pago (con 10%): débito, dinero en cuenta o 1 cuota están bien", () => {
    for (const elegido of ["debito", "credito"] as const) {
      expect(avisoMedio(elegido, { metodo: "debito", cuotas: 1 })).toBeNull();
      expect(avisoMedio(elegido, { metodo: "dinero_en_cuenta", cuotas: 1 })).toBeNull();
      expect(avisoMedio(elegido, { metodo: "credito", cuotas: 1 })).toBeNull();
    }
  });
  it("pagó en cuotas habiendo elegido un pago con descuento → aviso", () => {
    expect(avisoMedio("credito", { metodo: "credito", cuotas: 6 })).toMatch(/6 cuotas/);
    expect(avisoMedio("debito", { metodo: "credito", cuotas: 3 })).toMatch(/precio de lista/);
  });
  it("crédito en cuotas (precio de lista): cualquier forma de pago está bien", () => {
    expect(avisoMedio("cuotas", { metodo: "debito", cuotas: 1 })).toBeNull();
    expect(avisoMedio("cuotas", { metodo: "credito", cuotas: 1 })).toBeNull();
  });
  it("medio con el que queda la venta", () => {
    expect(medioReal("debito", { metodo: "credito", cuotas: 1 })).toBe("credito");
    expect(medioReal("credito", { metodo: "dinero_en_cuenta", cuotas: 1 })).toBe("debito");
    expect(medioReal("cuotas", { metodo: "debito", cuotas: 1 })).toBe("cuotas");
    expect(medioReal("credito", { metodo: "credito", cuotas: 3 })).toBe("cuotas");
  });
});

describe("configuración", () => {
  it("sandbox y producción usan variables distintas, y faltando una no hay config", () => {
    const env = { NAVE_SANDBOX_CLIENT_ID: "a", NAVE_SANDBOX_CLIENT_SECRET: "b", NAVE_SANDBOX_AUDIENCE: "c", NAVE_SANDBOX_POS_ID: "d" };
    expect(configNave("sandbox", env)).toEqual({ clientId: "a", clientSecret: "b", audience: "c", posId: "d" });
    expect(configNave("produccion", env)).toBeNull();
    expect(configNave("sandbox", { ...env, NAVE_SANDBOX_AUDIENCE: "" })).toBeNull();
    expect(configNave("sandbox", { ...env, NAVE_SANDBOX_CLIENT_ID: ' "a" ' })?.clientId).toBe("a");
  });
  it("ids de Nave seguros para armar URLs", () => {
    expect(idNaveValido("de759155-0904-4ada-afc2-05dc429d3d90")).toBe(true);
    expect(idNaveValido("../payments")).toBe(false);
    expect(idNaveValido("a?b=1")).toBe(false);
    expect(idNaveValido(123)).toBe(false);
  });
});
