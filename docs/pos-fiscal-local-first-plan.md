# Plan: POS local-first con controlador fiscal Epson

**Estado:** borrador de diseño, sin implementación  
**Fecha:** 2026-12-04  
**Proyecto:** WerpWeb ERP  
**Objetivo:** definir cómo construir un POS web moderno que pueda seguir vendiendo y emitiendo tickets fiscales durante cortes de internet, sincronizando los datos cuando se restablezca la conexión.

---

## 1. Resumen ejecutivo

Se propone un POS **local-first** compuesto por:

- El ERP central actual (Node.js + MySQL), que sigue siendo el maestro de productos, precios, impuestos, clientes y reportes.
- Un **agente local en C#/.NET** instalado en cada caja o servidor de tienda.
- Una base **SQLite local** dentro del agente.
- Una **cola de sincronización** (outbox) con identificadores UUID e idempotencia.
- La **impresora fiscal Epson** conectada al agente por USB, RS-232 o COM virtual.
- Una UI de POS servida localmente por el agente, o una aplicación de escritorio que envuelva esa UI.

La idea central:

> El POS siempre habla con el agente local. El agente guarda y fiscaliza la venta aunque no haya internet. Cuando la conexión vuelve, sincroniza las ventas con el ERP de forma idempotente.

Esto evita depender de la nube para vender y mantiene al ERP central como fuente de verdad para la administración y los reportes.

---

## 2. Decisiones de arquitectura

| Decisión | Elección propuesta |
|---|---|
| Dónde corre el controlador fiscal | En un agente local C#/.NET, junto a la impresora |
| Cómo se comunica el ERP con el agente | Conexión saliente del agente al ERP (HTTPS/WSS) |
| Dónde se guardan las ventas durante un corte | SQLite local en el agente |
| Cómo se sincronizan | Outbox + UUID + reintentos + acuses |
| Quién es el maestro de productos y precios | El ERP central |
| Quién es el maestro de la venta mientras está offline | El agente local |
| Quién es el maestro del documento fiscal | La impresora fiscal |
| UI del POS | Servida por el agente local, o desktop con WebView2 |
| Facturación electrónica ARCA | Circuito separado; no mezclar con controlador fiscal |

### Principios

1. **Vender no depende de internet.**
2. **La impresora fiscal no se maneja desde el navegador.**
3. **El ERP no envía comandos fiscales crudos.**
4. **Las ventas son hechos inmutables e idempotentes.**
5. **El alcance offline es acotado:** vender, cobrar, imprimir y cerrar caja.
6. **No se replica el ERP completo en cada tienda.**

---

## 3. Contexto actual

- El POS actual es un software viejo, probablemente en C#, con base de datos propia.
- Ya existe una importación de ventas históricas hacia el ERP nuevo.
- El POS nuevo actualmente registra ventas como datos de reporte; todavía no es el sistema transaccional definitivo.
- Las impresoras son Epson TM-T900FA (confirmar modelo y firmware exactos).
- La integración fiscal histórica usa una DLL/SDK de C#, puertos COM configurados manualmente y mensajes de bajo nivel.
- El ERP nuevo ya tiene integración con ARCA/WSFE para facturación electrónica, pero eso es un circuito distinto del controlador fiscal.

---

## 4. Alcance

### 4.1 Debe funcionar sin internet

- Apertura y cierre de caja.
- Búsqueda de productos por código, nombre o código de barras.
- Consulta de precio y stock local.
- Venta con múltiples líneas.
- Descuentos y recargos simples.
- Cobro en efectivo, tarjeta, transferencia u otros medios.
- Impresión de ticket fiscal.
- Nota de crédito o devolución, si la operación fiscal lo permite.
- Apertura de cajón.
- Consulta de últimas ventas.
- Cierre X y cierre Z.
- Login offline con credenciales cacheadas.

### 4.2 Puede requerir internet

- Compras.
- Facturación electrónica ARCA.
- Administración de usuarios y permisos.
- Altas y modificaciones de productos.
- Cambios de precios maestros.
- Reportes consolidados.
- Transferencias entre sucursales.
- Gestión de proveedores y clientes desde administración.
- Sincronización de stock central.

### 4.3 Fuera de alcance inicial

- Replicar todo el ERP en cada tienda.
- Facturación electrónica offline con CAE.
- Edición local de precios maestros.
- Integraciones bancarias o pasarelas de pago.
- Gestión completa de compras desde el POS.
- Multiempresa dentro del mismo agente.

---

## 5. Arquitectura propuesta

```text
┌──────────────────────────────┐
│ Terminal POS / navegador     │
│ (misma PC o LAN de tienda)   │
└──────────────┬───────────────┘
               │ HTTP local o LAN
               ▼
┌──────────────────────────────┐
│ Agente local C#/.NET         │
│                              │
│  ├── UI/API local del POS    │
│  ├── SQLite local            │
│  ├── Outbox de sincronización│
│  ├── Lógica mínima de venta  │
│  ├── Configuración COM       │
│  └── DLL/SDK fiscal          │
└──────────────┬───────────────┘
               │ USB / RS-232 / COM
               ▼
┌──────────────────────────────┐
│ Epson TM-T900FA              │
│ Controlador fiscal           │
└──────────────────────────────┘

               ▲
               │ HTTPS/WSS saliente
               │ (el agente inicia la conexión)
               │
┌──────────────┴───────────────┐
│ ERP central Node.js + MySQL  │
│                              │
│  ├── Catálogo y precios      │
│  ├── Clientes                │
│  ├── Ventas consolidadas     │
│  ├── Reportes                │
│  ├── Usuarios y roles        │
│  └── Reconciliación fiscal   │
└──────────────────────────────┘
```

### Por qué el agente inicia la conexión

- No requiere abrir puertos en la tienda.
- No depende de IP pública ni VPN.
- Funciona detrás de NAT, firewall o red móvil.
- Permite heartbeat y monitoreo desde el ERP.
- Evita problemas de mixed content y CORS del navegador.

---

## 6. Componentes

### 6.1 Agente local C#/.NET

Responsabilidades:

- Configurar y abrir el puerto COM o USB de la impresora.
- Detectar estado: online, papel, tapa, error, memoria fiscal.
- Exponer una API local para el POS.
- Servir la UI del POS, si se elige esa opción.
- Guardar ventas, pagos, movimientos y documentos fiscales en SQLite.
- Mantener una cola de sincronización persistente.
- Ejecutar la secuencia fiscal usando la DLL/SDK existente.
- Devolver número de ticket, punto de venta, totales y respuesta cruda.
- Sincronizar con el ERP cuando haya conexión.
- Registrar logs y eventos de diagnóstico.
- Exponer una pantalla local de configuración y prueba, solo en `127.0.0.1`.

Recomendaciones:

- Un agente por caja/impresora.
- Si una PC maneja varias impresoras, un agente con múltiples configuraciones o varios agentes separados.
- Cola persistente en SQLite, no en memoria.
- Token de dispositivo por estación.
- Actualización controlada del agente.
- Backups locales periódicos.

### 6.2 ERP central

Responsabilidades:

- Registrar estaciones fiscales y su estado.
- Publicar catálogo, precios, impuestos y clientes al agente.
- Recibir ventas sincronizadas.
- Validar totales e idempotencia.
- Consolidar stock, caja y reportes.
- Mostrar estado de sincronización por tienda.
- Reconciliar ventas contra cierres X/Z.
- Permitir reimpresión no fiscal y consultas de estado.
- Gestionar usuarios y permisos.

### 6.3 Impresora fiscal

La impresora sigue siendo la fuente de verdad del documento fiscal:

- Número de ticket.
- Punto de venta.
- Serie y memoria fiscal.
- Cierres X/Z.
- Estado de la memoria.
- Respuesta cruda ante errores.

El ERP guarda una copia y reconcilia, pero no inventa ni reemplaza la numeración fiscal.

### 6.4 UI del POS

Opciones evaluadas:

| Opción | Evaluación |
|---|---|
| PWA con service worker + IndexedDB | Útil como complemento, no como almacenamiento principal de ventas fiscales |
| UI servida por el agente local | **Recomendada para empezar** |
| Desktop con WebView2 o Electron | Buena si se necesita más control de ventana, arranque y actualizaciones |

La UI servida por el agente tiene la ventaja de que UI y API comparten origen, no hay mixed content y funciona sin internet.

---

## 7. Flujo fiscal de una venta

1. El cajero confirma la venta.
2. El agente guarda la venta como `draft` o `pending_fiscal`.
3. El agente abre el documento fiscal.
4. Envía líneas, descuentos, impuestos y pagos.
5. Cierra el documento.
6. La impresora devuelve el número fiscal y el resultado.
7. El agente guarda el documento fiscal y marca la venta como `fiscalized`.
8. El agente inserta el evento en la cola de sincronización.
9. El ERP recibe la venta y la registra de forma idempotente.
10. El ERP responde con un acuse.
11. El agente marca el evento como sincronizado.

### Estados recomendados

```text
draft
  ↓
queued
  ↓
sent
  ↓
printing
  ↓
fiscalized
  ↘ failed
  ↘ unknown
```

### Estado `unknown`

Es el estado más importante.

Ocurre cuando se envió el cierre fiscal pero no se recibió respuesta confiable: timeout, corte de red, cierre inesperado o error de comunicación.

En ese caso:

- No reintentar automáticamente.
- Consultar el último documento de la impresora.
- Comparar número, total, fecha y hora.
- Marcar la venta para resolución manual.
- Permitir que un supervisor confirme o anule.

El objetivo es evitar dos tickets fiscales para una misma venta.

---

## 8. Modo offline y sincronización

### 8.1 Modelo local-first

La venta se escribe primero en SQLite local. La sincronización es un proceso posterior y separado.

No se debe depender de:

- `localStorage`.
- `IndexedDB` como único almacenamiento.
- Una respuesta exitosa del ERP para imprimir.
- Una conexión permanente a internet.

### 8.2 Outbox

En la misma transacción local se guardan:

- Venta.
- Líneas.
- Pagos.
- Documento fiscal.
- Evento de sincronización.

Si falla la escritura, no se imprime. Si se imprime, la venta y el evento ya están persistidos.

### 8.3 Idempotencia

- Cada venta tiene un UUID generado localmente.
- Cada evento de sincronización tiene su propio UUID.
- El ERP hace `upsert` por UUID.
- Reenviar el mismo evento no duplica la venta.
- El agente guarda el acuse del ERP y no vuelve a enviar lo confirmado.

### 8.4 Reintentos

- Backoff exponencial.
- Lotes pequeños.
- Orden: venta antes que nota de crédito.
- Errores por evento, sin descartar toda la cola.
- Panel visible con “ventas pendientes: N”.
- Alertas si la cola supera un umbral.

### 8.5 Conflictos

| Dato | Política propuesta |
|---|---|
| Ventas | Hechos inmutables; UUID e idempotencia |
| Stock | Movimientos locales; consolidación posterior; diferencias temporales aceptadas |
| Clientes | UUID local; el ERP detecta duplicados y propone fusión |
| Precios | La venta conserva el precio aplicado; el ERP no lo reescribe |
| Caja | Sesión con UUID local; se sincroniza como evento |
| Usuarios | Caché local; revocación con demora hasta la próxima sync |

### 8.6 Snapshots de catálogo

El ERP publica una versión del catálogo con:

- Productos.
- Códigos de barras.
- Precios.
- Alícuotas de IVA.
- Impuestos internos y percepciones, si aplican.
- Clientes.
- Usuarios y roles.
- Configuración de la estación.
- Tipos de documento fiscal permitidos.

El agente descarga un snapshot completo o un delta. Cada venta guarda la versión de catálogo usada.

Cuando el agente tiene configurado `Agent:LocationCode`, pide el catálogo con ese código. El snapshot usa el local correspondiente (`POS-01`, `POS-02`, `POS-03`), filtra sus últimas ventas y devuelve una versión/ETag por local. Las ventas y cierres de caja llevan el mismo `locationCode`, por lo que el ERP los consolida en el local existente en lugar de crear uno nuevo.

El snapshot también incluye `inStock` (booleano) y `unitsPerPack` por producto, más la lista de insumos. La UI de pedidos internos usa `inStock` para mostrar por defecto solo productos con stock, sin exponer la cantidad disponible; el usuario puede activar “Mostrar todos” para incluir los que no tienen stock.

---

## 9. Modelo de datos propuesto

### 9.1 En el agente local

- `local_sales`
- `local_sale_items`
- `local_sale_payments`
- `local_fiscal_documents`
- `local_cash_sessions`
- `local_catalog_products`
- `local_catalog_customers`
- `local_users`
- `sync_outbox`
- `sync_state`
- `printer_events`
- `agent_settings`

### 9.2 En el ERP central

- `pos_agent_events` (bandeja idempotente de eventos del agente)
- `pos_agent_sales`
- `pos_agent_sale_items`
- `pos_agent_sale_payments`
- `pos_agent_cash_sessions`
- `pos_agent_cash_movements`
- `pos_agent_fiscal_events`
- `pos_sales` (ventas consolidadas para reportes)
- `pos_sale_items`
- `pos_cash_sessions` (sesiones de caja consolidadas)
- `pos_cash_movements` (retiros y cierres X/Z consolidados)
- `internal_orders` (pedidos internos de los locales a la planta)
- `internal_order_items`
- `internal_supplies` (insumos no cargados como productos)
- `customers.agent_customer_id` (vínculo con el cliente local)

### 9.3 Campos importantes

- `uuid` en ventas y eventos.
- `station_id`.
- `device_token`.
- `catalog_version`.
- `fiscal_document_number`.
- `fiscal_point_of_sale`.
- `printer_serial`.
- `fiscal_status`.
- `sync_status`.
- `created_at_local`.
- `synced_at`.
- `agent_sale_id` en `pos_sales` para que la consolidación sea idempotente.
- `agent_cash_session_id` en `pos_sales` para vincular cada venta a su sesión de caja.
- `agent_session_id` / `agent_movement_id` en las tablas consolidadas de caja.
- `location_code` en ventas y caja para mapear al `pos_locations` existente (`POS-01`, `POS-02`, `POS-03`).
- `agent_order_id` en `internal_orders`, con `order_no` (`PI-AAAA-0001`) asignado por el ERP.
- `raw_response`.

---

## 10. Contrato agente ↔ ERP

A alto nivel:

### Agente → ERP

- Heartbeat y estado de impresora.
- Resultado de trabajo fiscal.
- Lote de ventas locales.
- Alta y actualización de clientes locales.
- Estado de la cola.
- Errores y logs.

Los eventos implementados son `sale.created`, `sale.fiscal_updated`, `fiscal.event`, `cash.session.opened`, `cash.session.closed`, `cash.withdrawal`, `cash.x_report`, `cash.z_report`, `customer.created` e `internal_order.saved`. Se envían a `POST /api/pos/v1/agent/events/batch` y el ERP los proyecta de forma idempotente por `eventId`.

### ERP → Agente

- Catálogo y snapshot.
- Configuración de estación.
- Trabajos fiscales, si el ERP inicia la operación.
- Acuses de sincronización.
- Cambios de usuarios o permisos.
- Comandos de diagnóstico autorizados.

### Reglas

- El ERP nunca envía comandos fiscales crudos.
- El agente valida el esquema de cada trabajo.
- El agente rechaza trabajos sin token o con UUID inválido.
- Las respuestas incluyen estado, código de error y datos fiscales.
- Todo se registra para auditoría.

---

## 11. Consideraciones fiscales

- La impresora fiscal puede emitir tickets sin internet.
- La facturación electrónica ARCA/WSFE no puede emitir CAE sin conexión.
- Definir por tienda qué circuito fiscal usa.
- No emitir controlador fiscal y factura electrónica para la misma venta.
- Validar con el asesor fiscal:
  - Tipos de comprobante.
  - Notas de crédito y devoluciones.
  - Cierres X y Z.
  - Conservación de comprobantes.
  - Contingencia ante falla de impresora.
  - Requisitos de registro del software.
- Guardar la respuesta cruda de la impresora.
- Reconciliar ventas del ERP contra cierres X/Z.
- Mantener trazabilidad entre venta, ticket fiscal y cierre.

---

## 12. Seguridad

- Token por dispositivo/estación.
- TLS para la conexión agente ↔ ERP.
- UI local de administración solo en `127.0.0.1`.
- API local con autenticación.
- Base SQLite protegida por permisos y, si es posible, cifrada.
- Login offline con hash de contraseña o PIN.
- Roles cacheados.
- Revocación de usuarios con demora conocida.
- Backups locales.
- Registro de accesos y operaciones sensibles.
- Protección contra replay usando UUID y nonce.
- No exponer el agente directamente a internet.

---

## 13. Operación y soporte

- Instalador del agente.
- Configuración guiada de puerto COM.
- Prueba de impresión.
- Diagnóstico de estado.
- Logs con rotación.
- Actualización remota o asistida.
- Monitoreo de heartbeat por tienda.
- Alertas de agente offline, cola creciente o impresora con error.
- UPS para PC e impresora.
- Reloj sincronizado por NTP.
- Backups locales y procedimiento de restauración.
- Repuesto de impresora o impresora de contingencia.
- Procedimiento manual si falla la impresora.

---

## 14. Pruebas

### 14.1 Funcionales

- Venta simple.
- Venta con descuento.
- Venta con varios medios de pago.
- Venta por peso.
- Nota de crédito.
- Devolución.
- Apertura y cierre de caja.
- Cierre X.
- Cierre Z.
- Reimpresión no fiscal.

### 14.2 Offline

- Cortar internet y vender.
- Reiniciar el agente.
- Reiniciar la PC.
- Apagar la impresora.
- Quedarse sin papel.
- Abrir la tapa.
- Cortar la luz.
- Simular timeout después del cierre fiscal.
- Volver internet y sincronizar.
- Verificar que no se dupliquen ventas.
- Verificar que no se pierdan ventas.

### 14.3 Sincronización

- Envío duplicado.
- Reintento después de un error.
- Lote parcialmente confirmado.
- Conflicto de stock.
- Cliente duplicado.
- Catálogo desactualizado.
- Cola grande después de varios días offline.

### 14.4 Fiscal

- Secuencia de documentos.
- Numeración.
- Totales.
- Impuestos.
- Descuentos.
- Pagos.
- Respuesta ante errores.
- Recuperación de estado `unknown`.
- Reconciliación contra cierre Z.

### 14.5 Seguridad

- Token inválido.
- Replay.
- Usuario revocado.
- Acceso no autorizado a la API local.
- Manipulación de la base local.

---

## 15. Plan por fases

### Fase 0 — Relevamiento

- Relevar el POS actual en C#.
- Identificar DLL/SDK, versión, arquitectura y licencia.
- Documentar el protocolo y la configuración COM.
- Definir documentos fiscales y requisitos legales.
- Definir alcance offline y política de contingencia.

**Salida:** documento de alcance y decisiones cerradas.

### Fase 1 — Agente fiscal mínimo

- Abrir impresora.
- Consultar estado.
- Imprimir ticket de prueba.
- Leer respuesta.
- Configuración COM y diagnóstico.

**Salida:** impresión fiscal controlada desde el agente.

### Fase 2 — Venta fiscal completa

- Enviar líneas, impuestos, pagos y cierre.
- Guardar documento fiscal.
- Devolver número y totales.
- Manejo de errores básicos.

**Salida:** una venta fiscalizada de punta a punta.

### Fase 3 — SQLite y outbox

- Guardar ventas localmente.
- Cola persistente.
- UUID e idempotencia.
- Sincronización básica con el ERP.

**Salida:** ventas guardadas y sincronizadas sin duplicados.

### Fase 4 — Catálogo local y modo offline

- Snapshot de productos, precios, impuestos y clientes.
- Búsqueda local.
- Login offline.
- Venta sin internet.
- Indicador de modo offline.

**Salida:** una caja puede vender y fiscalizar con internet cortado.

### Fase 5 — UI local del POS

- Servir la UI desde el agente.
- Flujo de caja, venta, cobro y ticket.
- Panel de ventas pendientes.
- Diagnóstico de impresora.

**Salida:** POS usable desde el agente local.

### Fase 6 — Sincronización robusta

- Reintentos.
- Lotes.
- Acuses.
- Conflictos.
- Reconciliación.
- Panel de estado por tienda.

**Salida:** sincronización confiable después de cortes prolongados.

### Fase 7 — Piloto

- Una tienda.
- Una caja.
- Cortes de internet simulados.
- Operación real controlada.
- Comparación contra el sistema viejo.

**Salida:** criterios de aceptación cumplidos.

### Fase 8 — Despliegue progresivo

- Instalación por caja.
- Capacitación.
- Soporte cercano.
- Monitoreo.
- Retiro gradual del sistema viejo.

---

## 16. Criterios de aceptación

- Una venta se puede completar sin internet.
- El ticket fiscal se imprime correctamente.
- La venta queda guardada localmente.
- Al volver internet, la venta se sincroniza una sola vez.
- No se duplican ventas ni documentos fiscales.
- No se pierden ventas ante reinicios o cortes de luz.
- El ERP puede reconciliar la venta con el cierre fiscal.
- El stock y los reportes convergen después de la sincronización.
- El personal puede ver claramente si está online u offline.
- El personal puede ver cuántas ventas quedan pendientes.
- Un error de impresora no deja la venta en un estado ambiguo sin diagnóstico.

---

## 17. Riesgos y mitigaciones

| Riesgo | Mitigación |
|---|---|
| DLL de 32 bits o dependiente de sesión de escritorio | Agente x86 o app de bandeja; validar desde el inicio |
| Duplicar lógica de negocio entre C# y Node | Lógica local mínima, catálogo con precios e impuestos, tests compartidos |
| Duplicados fiscales por timeout | Estado `unknown`, consulta de último documento, no reintento automático |
| Pérdida de la base local | Backups, sincronización frecuente, procedimiento de recuperación |
| Cortes prolongados | Cola persistente, monitoreo de espacio, alertas |
| Cambios de precios durante el corte | Snapshot versionado y precio congelado en la venta |
| Stock inconsistente | Movimientos locales y consolidación; política de negocio definida |
| Usuarios revocados que siguen operando offline | Ventana de gracia conocida y sync rápida |
| Antivirus o firewall bloqueando el agente | Instalador firmado, exclusiones documentadas, diagnóstico |
| Cambios de driver o Windows | Pruebas de regresión y reinstalación simple |
| Soporte remoto difícil | Logs, heartbeat, diagnóstico y acceso remoto autorizado |
| Mezcla con facturación electrónica | Definir circuito por tienda y no emitir dos documentos |

---

## 18. Relevamiento pendiente del POS actual

Datos a recopilar antes de construir:

### 18.1 Software C#

- Nombre y ruta de la solución.
- Versión de .NET.
- Arquitectura: x86, x64, AnyCPU.
- Frameworks y dependencias.
- Cómo se ejecuta: escritorio, servicio, tarea programada.
- Cómo se actualiza.
- Dónde guarda la configuración.

### 18.2 DLL/SDK fiscal

- Nombre exacto de la DLL.
- Versión.
- Arquitectura: 32/64 bits.
- Licencia y condiciones de uso.
- Documentación disponible.
- Dependencias: COM, OCX, ActiveX, .NET, drivers.
- Si requiere interfaz gráfica o puede correr como servicio.
- Cómo se inicializa.
- Cómo se consulta el estado.
- Cómo se recupera de errores.

### 18.3 Impresora

- Modelo exacto y firmware.
- Conexión: USB, RS-232, USB virtual COM.
- Puerto, baudios, paridad, bits de datos, stop bits, flow control.
- Timeouts.
- Secuencia de inicialización.
- Comandos de estado.
- Manejo de papel, tapa, error y memoria fiscal.
- Cómo se hacen X y Z.
- Cómo se emiten notas de crédito.
- Cómo se reimprime.
- Códigos de error.

### 18.4 Operación

- Tipos de comprobante que se usan.
- Punto de venta por tienda.
- Series de impresoras.
- Medios de pago.
- Descuentos y recargos.
- Percepciones e impuestos.
- Productos por peso.
- Redondeos.
- Moneda extranjera.
- Cierres diarios.
- Contingencia actual ante fallas.

### 18.5 Integración con el ERP

- Esquema de la base vieja.
- Cómo se identifican ventas y líneas.
- Cómo se relacionan tickets, clientes y productos.
- Cómo se importan hoy.
- Qué datos faltan o se pierden en la importación.

### 18.6 Infraestructura

- Cantidad de tiendas y cajas.
- PC de cada caja: Windows, recursos, antivirus.
- Conectividad.
- Impresoras por caja.
- Posibilidad de servidor local por tienda.
- UPS.
- Acceso remoto para soporte.

### 18.7 Evidencia útil

- Logs de comunicación fiscal.
- Capturas de respuestas de la impresora.
- Tickets de ejemplo.
- Cierres X/Z de ejemplo.
- Código de la DLL o ejemplos de uso.
- Manual del controlador fiscal.

---

## 19. Preguntas abiertas

1. ¿El ERP estará en la nube o en un servidor local por tienda?
2. ¿Cada caja tiene su propia PC o hay un servidor de tienda?
3. ¿La impresora es USB o RS-232?
4. ¿La DLL actual sigue soportada y es compatible con .NET moderno?
5. ¿La DLL es de 32 bits?
6. ¿La DLL requiere una sesión de usuario o puede correr como servicio?
7. ¿Qué documentos fiscales debe emitir el POS?
8. ¿Las tiendas usan controlador fiscal, factura electrónica o ambos?
9. ¿Qué pasa legalmente si no se puede emitir un ticket?
10. ¿Se permite vender con stock negativo durante un corte?
11. ¿Cuánto tiempo máximo puede estar una caja sin internet?
12. ¿Quién administra los backups locales?
13. ¿Quién da soporte en la tienda?
14. ¿Se puede instalar un servidor local en cada tienda?
15. ¿Se necesita integración con balanzas, lectores o cajón?

---

## 20. Próximos pasos

1. Completar el relevamiento del POS actual en C#.
2. Confirmar el modelo exacto y la conexión de la impresora.
3. Decidir si la UI del POS será servida por el agente o empaquetada como desktop.
4. Definir el alcance offline definitivo.
5. Diseñar el contrato de sincronización.
6. Armar una prueba de concepto en una sola caja.
7. Validar con el asesor fiscal.
8. Recién después, planificar el desarrollo completo.

---

## 21. Anexo: análisis del POS legado

El relevamiento técnico del POS actual en C# está documentado en:

`docs/legacy-pos-csharp-analysis.md`

Incluye la DLL fiscal, la configuración COM, el flujo de impresión, la persistencia en JSON, la sincronización con la base vieja, los hallazgos críticos y el mapeo de datos hacia el ERP nuevo.

---

## 22. Nota final

El POS local-first no reemplaza al ERP: lo complementa. El ERP sigue siendo el cerebro administrativo y el lugar donde se consolidan los datos. El agente local es la caja registradora física, la impresora fiscal y la garantía de que se puede seguir vendiendo cuando la nube no está disponible.

La clave para que esto funcione no es solo “guardar ventas offline”, sino diseñar correctamente:

- Idempotencia.
- Estados fiscales.
- Snapshots de catálogo.
- Política de conflictos.
- Reconciliación.
- Backups y recuperación.

Con esas piezas, el sistema puede ser simple para el cajero y robusto para la operación.
