# BBQ Smoke House · Saloon Texano (concepto B)

Concepto de sitio web **demo** para BBQ Smoke House (carnes ahumadas estilo Austin-Texas, La Mesa, Cundinamarca).

**Ver en vivo:** https://cesargonzandres.github.io/bbq-saloon-texano/

Transiciones de página completa (puertas de saloon, cuchilla, iris, persianas), Home + sección Productos con carrito, cuentas, pagos simulados y mascota Choco. Sin dependencias de build (DOM puro).

## Qué es y qué NO es (importante)

- Es una **maqueta de diseño** estática (HTML/CSS/JS) para mostrar al cliente. Está marcada `noindex` para que los buscadores no la indexen y lleva una etiqueta "DEMO".
- **Los precios (COP) y las fotos son de ejemplo.** Faltan los precios y fotos reales del negocio.
- **Pagos, cuentas de cliente y el chatbot "Choco" son simulados.** Las cuentas y direcciones se guardan solo en el `localStorage` del navegador; no hay cobros reales ni envío de pedidos.
- El impoconsumo (8 %) está incluido como constante de referencia: **debe confirmarlo el contador** antes de usarse.

## Qué necesita una versión real

1. **Backend + base de datos** para cuentas, direcciones (la primera es la predeterminada), pedidos y estados.
2. **Pasarela de pagos** (Wompi, Mercado Pago, y opcionalmente Nequi/transferencia/contraentrega) con llaves privadas **solo en el servidor** y webhooks de confirmación.
3. **Proxy para el chatbot**: la clave de la API del modelo, el prompt de sistema, los filtros anti-inyección y los límites por IP/costo deben vivir en el servidor, nunca en el navegador.
4. Dominio propio, HTTPS, política de datos personales (Habeas Data, Ley 1581) y términos de compra.
5. Quitar `noindex` y la etiqueta DEMO, y añadir analítica/SEO local (Google Business Profile, WhatsApp de pedidos).

## Publicación

GitHub Pages desde la rama `main`, carpeta raíz. Sin paso de build.

