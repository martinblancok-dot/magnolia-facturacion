-- Cobros con el QR físico de Nave (Galicia) iniciados desde la caja.
-- Cada cobro es una "intención de pago" que la caja carga en el QR del mostrador con el monto de la venta.
-- venta_id es el id que la caja le da a la venta (la venta puede llegar al servidor después, si no hay internet).
-- Solo el servidor lee y escribe esta tabla (RLS sin políticas).
create table if not exists public.nave_cobros (
  id uuid primary key default gen_random_uuid(),
  venta_id uuid not null,
  ambiente text not null check (ambiente in ('sandbox', 'produccion')),
  monto numeric(14,2) not null check (monto > 0),
  medio_elegido text not null check (medio_elegido in ('debito', 'credito', 'cuotas')),
  -- pendiente: esperando que paguen · aprobado · rechazado · vencido · cancelado · devuelto · error (no se pudo crear)
  estado text not null default 'pendiente' check (estado in ('pendiente', 'aprobado', 'rechazado', 'vencido', 'cancelado', 'devuelto', 'error')),
  payment_request_id text unique,
  payment_id text unique,
  expira_en timestamptz not null,
  -- Cómo pagó realmente el cliente, según Nave
  metodo text,            -- dinero_en_cuenta · debito · credito
  cuotas int,
  billetera text,
  pagador_doc_tipo text,
  pagador_doc_nro text,
  pagador_nombre text,
  -- Pagó distinto de lo elegido (ej. en cuotas habiendo elegido un pago con descuento)
  aviso text,
  resolucion text check (resolucion in ('aceptado', 'diferencia', 'devuelto')),
  resuelto_por uuid,
  resuelto_en timestamptz,
  motivo text,            -- detalle de un rechazo o error
  terminal text,
  turno_id uuid,
  creado_por uuid not null,
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now()
);
create index if not exists nave_cobros_venta on public.nave_cobros (venta_id);
create index if not exists nave_cobros_pendientes on public.nave_cobros (ambiente, estado, expira_en);
alter table public.nave_cobros enable row level security; -- sin políticas: solo el servidor

-- Qué cuenta de ARCA factura los cobros de Nave: ajustes clave "emisor_nave" (id del usuario).
-- Si no está, se usa la del efectivo ("emisor_efectivo"), que es la de Martín.
