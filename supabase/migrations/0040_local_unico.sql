-- Deco y Beauty funcionan en un solo local: la caja que queda se llama "Magnolia".
-- No borra nada: las ventas, cierres y stock de Magnolia Beauty (local 2) se conservan.
update public.locales set nombre = 'Magnolia' where id = 1;
