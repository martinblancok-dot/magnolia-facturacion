import { generarPDF } from "@/lib/pdf";
import { numeroFactura } from "@/lib/formato";
import { clienteServidor } from "@/lib/supabase/almacen";
import { soloDuenio } from "@/lib/supabase/sesion";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const u = await soloDuenio();
  const { id } = await ctx.params;
  const db = clienteServidor();
  // Martín y Sofi pueden ver las facturas de las dos cuentas (las de caja las emite una u otra según el pago)
  const { data: f } = await db.from("facturas").select("*").eq("id", id).maybeSingle();
  if (!f || (f.usuario_id !== u.id && !f.venta_id && !f.cc_pago_id)) return new Response("No encontrada", { status: 404 });
  const { data: e } = await db.from("emisores").select("*").eq("usuario_id", f.usuario_id).maybeSingle();
  if (!e) return new Response("No encontrada", { status: 404 });

  const bytes = await generarPDF({
    emisor: { nombre: e.nombre, cuit: e.cuit, domicilio: e.domicilio, ingresosBrutos: e.ingresos_brutos, inicioActividades: e.inicio_actividades },
    factura: {
      puntoVenta: f.punto_venta, numero: f.numero, fecha: f.fecha, importe: Number(f.importe),
      cae: f.cae, caeVence: f.cae_vence, ambiente: f.ambiente,
    },
    receptor: f.receptor_doc_tipo || f.receptor_nombre ? { docTipo: f.receptor_doc_tipo, docNro: f.receptor_doc_nro, nombre: f.receptor_nombre, condIva: f.receptor_cond_iva } : null,
    detalle: f.detalle ?? null,
  });
  return new Response(Buffer.from(bytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="Factura-C-${numeroFactura(f.punto_venta, f.numero)}.pdf"`,
    },
  });
}
