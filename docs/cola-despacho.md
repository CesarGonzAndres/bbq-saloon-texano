# Cola de despacho (domicilios y recoger)

## Cómo funciona
1. Cocina marca el pedido como **Listo para despacho** (estado `ready`).
2. Si es domicilio o recoger, entra solo a la cola con un **turno consecutivo del día** (se reinicia a las 00:00 hora de Bogotá). Pedidos en mesa no entran.
   - Supabase: trigger `orders_dispatch_turn` (migración `20261223050000_cola_despacho.sql`), guarda `data.dispatch = {turn, date, readyAt, state}`.
   - Demo: la misma regla en `bbq-orders.js` (`updateStatus`), contador en `localStorage bbq_dispatch_turn_v1`.
   - Si el pedido vuelve a "listo" el mismo día conserva su turno.
3. Pestaña **Despacho** (`admin/despacho.js`): cola ordenada por hora de "listo", posición, tiempo en espera (amarillo a 10 min, rojo a 20; configurable con `settings.rules.dispatch = {warnMin, lateMin}`), contadores (siguiente turno, espera promedio, más antiguo).
4. Estados de despacho (`data.dispatch.state`): `waiting` → `enroute` (domicilio, "En camino") o `notified` (recoger, "Cliente avisado") → `delivered` (estado normal del pedido). RPC `dispatch_step` (roles admin y caja).
5. Avisos: sonido + aviso cuando entra un pedido a la cola y cuando uno supera el umbral rojo.

## Pendiente: plataformas de delivery (Rappi, DiDi Food, iFood, otras de Colombia)
NO implementado. Dejado abierto así:
- `BBQOrders.CHANNELS` y `BBQOrders.channelOf(o)`: canal del pedido (`o.channel || o.source`); la cola ya muestra "vía <canal>".
- `orders.source` acepta además `rappi`, `didi`, `ifood`, `otro` (la migración amplía el check). `create_order` sigue aceptando solo web/whatsapp/manual.
- Contrato previsto: pedido de plataforma = `channel` + `external: {platform, ref}`; debería crearse con una función del servidor (webhook/Edge Function) y entra a la misma cola cuando cocina lo marca listo. Falta: credenciales/convenio con cada plataforma, mapeo de productos, y devolver estado a la plataforma.
