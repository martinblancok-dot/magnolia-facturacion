-- Quién pagó (titular de la transferencia), tal como lo informa Mercado Pago. Sirve para facturar a su nombre.
alter table public.cobros add column if not exists payer_doc_tipo text;
alter table public.cobros add column if not exists payer_doc_nro text;
alter table public.cobros add column if not exists payer_nombre text;
