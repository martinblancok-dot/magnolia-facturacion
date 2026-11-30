-- Facturas emitidas a mano desde la caja (botón "Facturar" de una venta o de un pago de cuenta corriente).
-- Cada venta / pago puede tener una sola factura. El detalle de lo vendido se guarda con la factura.
alter table public.facturas add column if not exists venta_id uuid references public.ventas(id);
alter table public.facturas add column if not exists cc_pago_id uuid references public.cc_pagos(id);
alter table public.facturas add column if not exists receptor_doc_tipo int;      -- 80 = CUIT, 96 = DNI; vacío = consumidor final
alter table public.facturas add column if not exists receptor_doc_nro text;
alter table public.facturas add column if not exists receptor_nombre text;
alter table public.facturas add column if not exists receptor_cond_iva int;      -- código ARCA (5 = consumidor final)
alter table public.facturas add column if not exists detalle jsonb;              -- [{nombre, cantidad, precio_unitario, total}]
create unique index if not exists facturas_venta_unica on public.facturas (venta_id) where venta_id is not null;
create unique index if not exists facturas_cc_pago_unico on public.facturas (cc_pago_id) where cc_pago_id is not null;

-- Qué cuenta de ARCA factura el efectivo: se guarda en ajustes (clave "emisor_efectivo", valor = id del usuario).
