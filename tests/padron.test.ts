import { describe, expect, it } from "vitest";
import { cuilesPosibles, leerPersona, xmlGetPersona } from "../src/lib/arca/padron";
import { cuitValido } from "../src/lib/factura-caja";

const resp = (personaReturn: Record<string, unknown>) => ({ getPersona_v2Response: { personaReturn } });

describe("padrón de ARCA", () => {
  it("empresa con IVA: razón social y responsable inscripto", () => {
    const p = leerPersona(resp({ datosGenerales: { razonSocial: "EMPRESA SA", tipoPersona: "JURIDICA" }, datosRegimenGeneral: { impuesto: [{ idImpuesto: "30" }, { idImpuesto: "10" }] } }));
    expect(p).toEqual({ nombre: "EMPRESA SA", condIva: 1, tipo: "JURIDICA" });
  });
  it("persona con monotributo: apellido y nombre", () => {
    const p = leerPersona(resp({ datosGenerales: { apellido: "LOPEZ", nombre: "ANA", tipoPersona: "FISICA" }, datosMonotributo: { impuesto: { idImpuesto: "20" } } }));
    expect(p).toMatchObject({ nombre: "LOPEZ ANA", condIva: 6 });
  });
  it("persona sin IVA ni monotributo es consumidor final; IVA exento se reconoce", () => {
    expect(leerPersona(resp({ datosGenerales: { apellido: "PEREZ", nombre: "JUAN" } })).condIva).toBe(5);
    expect(leerPersona(resp({ datosGenerales: { razonSocial: "X" }, datosRegimenGeneral: { impuesto: { idImpuesto: "32" } } })).condIva).toBe(4);
  });
  it("CUIT inexistente devuelve el mensaje de ARCA", () => {
    expect(() => leerPersona(resp({ errorConstancia: { error: "No existe persona con ese Id" } }))).toThrow(/No existe persona/);
  });
  it("arma el pedido con el CUIT consultado", () => {
    expect(xmlGetPersona({ cuit: "20123456786", token: "t", sign: "s" }, "30615782323")).toContain("<idPersona>30615782323</idPersona>");
  });
});

describe("CUIL posibles de un DNI", () => {
  it("arma los cuatro prefijos con dígito verificador (los que son CUIT válido pasan el control)", () => {
    const c = cuilesPosibles("12.345.678");
    expect(c).toHaveLength(4);
    expect(c.map((x) => x.slice(0, 2))).toEqual(["20", "27", "23", "24"]);
    expect(c[0]).toBe("20123456786");
    expect(c.every((x) => x.slice(2, 10) === "12345678")).toBe(true);
    expect(cuitValido(c[0])).toBe(true);
  });
  it("completa DNIs de 7 números con un cero adelante", () => {
    expect(cuilesPosibles("1234567")[0].slice(2, 10)).toBe("01234567");
  });
});
