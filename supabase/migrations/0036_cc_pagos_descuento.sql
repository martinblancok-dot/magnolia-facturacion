-- Descuento por pagar a tiempo una cuenta corriente.
-- cc_pagos.monto sigue siendo la plata que realmente entró (lo que se cruza con Mercado Pago y entra a la caja);
-- cc_pagos.descuento es lo que se perdonó. La deuda baja en monto + descuento.
alter table public.cc_pagos add column if not exists descuento numeric(14,2) not null default 0 check (descuento >= 0);
