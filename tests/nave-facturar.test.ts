import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { pasarNaveAFacturar, idCobroNave } from "../src/lib/supabase/nave";

type Fila = Record<string, unknown>;
// Supabase falso, solo con lo que usa pasarNaveAFacturar
function fakeDb(t: Record<string, Fila[]>) {
  const insertados: Fila[] = [];
  const from = (tabla: string) => {
    let filas = [...(t[tabla] ?? [])];
    const q = {
      select: () => q,
      eq: (c: string, v: unknown) => { filas = filas.filter((f) => f[c] === v); return q; },
      gte: (c: string, v: string) => { filas = filas.filter((f) => String(f[c]) >= v); return q; },
      in: (c: string, vs: unknown[]) => { filas = filas.filter((f) => vs.includes(f[c])); return q; },
      limit: () => q,
      upsert: (nuevas: Fila[]) => { insertados.push(...nuevas); return { select: () => Promise.resolve({ data: nuevas.map((_, i) => ({ id: String(i) })), error: null }) }; },
      then: (r: (x: { data: Fila[]; error: null }) => void) => r({ data: filas, error: null }),
    };
    return q;
  };
  return { db: { from } as unknown as SupabaseClient, insertados };
}

const V = (n: number) => `00000000-0000-0000-0000-00000000000${n}`;
const ahora = new Date("2026-12-29T20:00:00Z");
const cobro = (venta: string, extra: Fila = {}): Fila => ({
  id: `c-${venta}-${Math.random()}`, venta_id: venta, ambiente: "produccion", estado: "aprobado", monto: 100, metodo: "debito", cuotas: 1,
  aviso: null, resolucion: null, pagador_doc_tipo: "DNI", pagador_doc_nro: "123", pagador_nombre: "Ana",
  creado_en: "2026-12-29T15:00:00Z", actualizado_en: "2026-12-29T15:01:00Z", ...extra,
});
const venta = (id: string, extra: Fila = {}): Fila => ({ id, total: 100, anulada: false, prueba: false, turno_id: "T1", creada_en: "2026-12-29T15:00:00Z", ...extra });

describe("pasarNaveAFacturar", () => {
  it("pasa a facturar solo las ventas listas, una fila por venta", async () => {
    const { db, insertados } = fakeDb({
      nave_cobros: [
        cobro(V(1)),                                             // lista
        cobro(V(2)),                                             // turno abierto
        cobro(V(3), { aviso: "pagó en cuotas" }),                // aviso sin resolver
        cobro(V(4)),                                             // ya facturada desde la caja
        cobro(V(5), { monto: 60 }), cobro(V(5), { monto: 40, metodo: "credito", cuotas: 3, aviso: "x", resolucion: "diferencia" }), // dos pagos
        cobro(V(6)),                                             // anulada
        cobro(V(7), { monto: 50 }),                              // no se cobró entera con Nave
        cobro(V(8), { ambiente: "sandbox" }),                    // prueba
      ],
      ventas: [venta(V(1)), venta(V(2), { turno_id: "T2" }), venta(V(3)), venta(V(4)), venta(V(5)), venta(V(6), { anulada: true }), venta(V(7)), venta(V(8))],
      turnos_caja: [{ id: "T1", cerrada_en: "2026-12-29T19:00:00Z" }, { id: "T2", cerrada_en: null }],
      facturas: [{ venta_id: V(4) }],
      cobros: [],
      ajustes: [{ clave: "emisor_nave", valor: "martin" }],
    });
    const n = await pasarNaveAFacturar(db, ahora);
    expect(n).toBe(2);
    expect(insertados.map((f) => f.mp_id)).toEqual([idCobroNave(V(1)), idCobroNave(V(5))]);
    expect(insertados[0]).toMatchObject({ usuario_id: "martin", importe: 100, estado: "a_facturar", origen: "qr", dia: "2026-12-29", payer_nombre: "Ana" });
    expect(insertados[1].detalle).toBe("Nave · débito + crédito 3 cuotas");
  });

  it("no repite una venta que ya está en la lista", async () => {
    const { db, insertados } = fakeDb({
      nave_cobros: [cobro(V(1))], ventas: [venta(V(1))], turnos_caja: [{ id: "T1", cerrada_en: "x" }],
      facturas: [], cobros: [{ mp_id: idCobroNave(V(1)) }], ajustes: [{ clave: "emisor_efectivo", valor: "martin" }],
    });
    expect(await pasarNaveAFacturar(db, ahora)).toBe(0);
    expect(insertados).toHaveLength(0);
  });

  it("venta sin turno: espera 12 horas", async () => {
    const base = { nave_cobros: [cobro(V(1))], turnos_caja: [], facturas: [], cobros: [], ajustes: [{ clave: "emisor_nave", valor: "m" }] };
    expect(await pasarNaveAFacturar(fakeDb({ ...base, ventas: [venta(V(1), { turno_id: null })] }).db, ahora)).toBe(0);
    expect(await pasarNaveAFacturar(fakeDb({ ...base, ventas: [venta(V(1), { turno_id: null, creada_en: "2026-12-29T01:00:00Z" })] }).db, ahora)).toBe(1);
  });
});
