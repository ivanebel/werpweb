# Análisis del POS legado en C# (`pos-v2`)

**Estado:** análisis técnico, sin modificaciones al proyecto legado  
**Fecha:** 2026-12-04  
**Alcance:** `E:\Temp\opencode\legacy-pos\pos-v2` y `E:\Temp\opencode\legacy-pos\werp-conexion`  
**Objetivo:** entender la integración fiscal, la persistencia local, la sincronización y los riesgos antes de construir el nuevo POS local-first.

---

## 1. Resumen ejecutivo

El POS legado ya resuelve dos cosas importantes:

1. **Habla con la impresora fiscal Epson** mediante una DLL nativa de 32 bits (`EpsonFiscalInterface.dll`, versión 2.6.0).
2. **Puede funcionar sin internet** usando archivos JSON locales para productos, clientes, ventas y cierres.

La buena noticia es que la DLL y las firmas P/Invoke se pueden reutilizar casi directamente en el agente C# nuevo. La mala noticia es que la lógica de venta, persistencia, sincronización y seguridad tiene problemas serios que **no conviene replicar**.

Hallazgos más importantes:

- La DLL es **nativa x86**, no administrada. El agente nuevo debe compilar para **x86**.
- La venta se escribe en JSON **antes** de imprimir y con `Task.Run`, sin esperar el resultado.
- No hay un estado fiscal confiable: una venta puede quedar registrada aunque la impresora falle.
- El número de comprobante se **predice** antes de imprimir; no se confirma contra la impresora después del cierre.
- El método de pago que recibe la impresora es **siempre efectivo**, incluso en ventas con tarjeta o billetera.
- El IVA está **hardcodeado al 21%** en los totales y en el envío de ítems; solo hay un caso exento.
- Los productos vendidos por peso no se envían con unidad de medida kilogramo; se envía unidad genérica.
- La sincronización a la base vieja no es idempotente: un corte entre el `INSERT` y el `Move` puede duplicar ventas.
- Los cierres X/Z se calculan desde los JSON locales, no desde la impresora, y los errores de impresión se ignoran.
- Hay **credenciales SSH, MySQL y FTP hardcodeadas** en el código, además de contraseñas guardadas en la configuración del usuario y validación de certificados desactivada en el auto-update.
- El login offline devuelve el último usuario guardado sin validar la clave ingresada.

Conclusión: el proyecto legado sirve como **referencia de protocolo y de flujo fiscal**, pero el nuevo POS debe implementar su propia persistencia transaccional, estados fiscales, idempotencia y seguridad.

---

## 2. Inventario técnico

### 2.1 Proyecto `pos-v2`

| Dato | Valor |
|---|---|
| Tipo | WPF |
| Framework | `net6.0-windows` |
| Plataforma | `x86` |
| Versión | `1.0.2.26` |
| Arquitectura | MVVM parcial |
| Paquetes principales | Newtonsoft.Json, NLog, MaterialDesign, AutoUpdater.NET, QRCodeEncoderLibrary |
| Referencia | `werp-conexion` |
| DLL fiscal | `EpsonFiscalInterface.dll` copiada al output |

### 2.2 Proyecto `werp-conexion`

| Dato | Valor |
|---|---|
| Framework | `net6.0-windows` |
| Base de datos | MySQL (`MySql.Data`) |
| Túnel | SSH (`Renci.SshNet`) |
| AFIP | `cliente-afip.exe` (prototipo incompleto) |
| XML | Utilidades de conexión XML |

### 2.3 DLL fiscal

| Dato | Valor |
|---|---|
| Archivo | `EpsonFiscalInterface.dll` |
| Tipo | Nativa |
| Arquitectura | 32 bits (`PE Machine 0x014C`) |
| Versión | `2.6.0` |
| Descripción | `Epson Fiscal Interface dynamic library (32-bit)` |
| Empresa | Epson |
| Importación | P/Invoke `DllImport`, `CharSet.Ansi`, `CallingConvention.StdCall` |

### 2.4 Configuración y carpetas

`Config.json` define:

- Timer de subida de ventas: **5 minutos**.
- Raíz absoluta del sistema.
- Carpetas: `WPOS`, `JSON`, `Ventas`, `VentasProcesadas`, `Cierres`, `Recibos`, `Productos`, `Clientes`, `Varios`, `Logs`, `Backups`.

Los logs se escriben con NLog en:

- `Logs/yyyy-MMPOS.txt`
- `Logs/yyyy-MMGRAL.txt`

La carpeta `bin` incluye la compilación, la DLL fiscal, configuraciones, listas JSON y ventas de ejemplo. Es material sensible: contiene datos operativos y debe tratarse como confidencial.

---

## 3. Integración fiscal

### 3.1 Archivo principal

Casi toda la integración está en:

```text
pos-v2/Control/ControlImpresoraFiscal.cs
```

Es una clase estática envuelta en una clase de instancia que declara las funciones nativas al final del archivo.

### 3.2 Conexión

Secuencia observada:

1. `ConfigurarVelocidad(9600)`
2. `ConfigurarPuerto(PuertoCOM)`
3. `Conectar()`

Detalles:

- La velocidad está hardcodeada en **9600**.
- El puerto COM sale del usuario de la base vieja: `res_usuario.puerto_com`.
- El valor de ejemplo es `"3"`, no `"COM3"`. La DLL espera el formato que ya usa el POS viejo.
- `Inicializar()` hace `Cancelar()`, `Desconectar()` y reconecta.
- `Desconectar()` se usa al finalizar.
- No se valida la versión de la DLL al iniciar; solo se verifica que el archivo exista.

### 3.3 Documentos fiscales

Constantes usadas:

| Constante | Valor | Uso |
|---|---:|---|
| `ID_TIPO_COMPROBANTE_TIQUET` | 1 | Ticket consumidor final (AFIP 83) |
| `ID_TIPO_COMPROBANTE_TIQUE_FACTURA` | 2 | Factura A/B (AFIP 81/82) |
| `ID_TIPO_COMPROBANTE_TIQUE_NOTA_DE_CREDITO` | 3 | Nota de crédito (AFIP 110/112/113) |
| `ID_TIPO_COMPROBANTE_TIQUE_NOTA_DE_DEBITO` | 4 | Nota de débito (AFIP 115/116) |
| `ID_TIPO_COMPROBANTE_DNFH_INTERNAL_USE` | 22 | Documento no fiscal homologado (AFIP 950) |
| `ID_TIPO_COMPROBANTE_RECIBO_B` | 53 | Recibo B |

La apertura se hace con `AbrirComprobante(tipo)`.

Para facturas A/B y notas de crédito se cargan datos del cliente con `CargarDatosCliente(...)`.

Observaciones:

- Para Factura A/B se usa un **comprobante asociado fijo**: `083-00001-00000027`.
- Si el cliente no tiene documento, se usa `20-11111111-2` como fallback.
- Factura B carga el documento como CUIL y condición IVA Consumidor Final.
- Factura A carga CUIT y la condición IVA real.
- No queda claro si el comprobante asociado fijo es un requisito de la impresora o un parche. Hay que verificarlo con la impresora real.

### 3.4 Ítems, IVA y unidades

Método principal:

```text
ImprimirItem(200, descripcion, cantidad, precio, id_tasa_iva, ...)
```

Observaciones críticas:

- La tasa de IVA se envía **siempre 21%** (`ID_TASA_IVA_21_00 = 5`).
- Existe un método para ítems exentos (`ID_TASA_IVA_EXENTO = 1`).
- No se usa la alícuota real del producto, aunque el modelo `Producto` tiene `AlicuotaIva`.
- Los totales de la venta también usan `1.21` fijo.
- No hay soporte efectivo para 10.5% ni para otros tratamientos.
- La unidad de medida enviada en el método principal es **7 (unidad)**.
- No se envía unidad 1 (kilogramo) para productos vendidos por peso.
- El código de condición IVA se envía como 7 (Consumidor Final) en una de las variantes.
- El precio se envía en algunos casos con IVA y en otros sin IVA, según la condición del cliente:
  - Consumidor Final: precio con IVA.
  - Responsable Inscripto / Factura: precio sin IVA.
  - Exento: precio con IVA y tasa exenta.

Esto es importante: el nuevo POS no puede copiar sin más esta lógica si va a manejar 21%, 10.5%, exento, percepciones o productos por peso.

### 3.5 Pagos

Existen métodos para:

- Efectivo: código AFIP 8.
- Tarjeta de crédito: código 20.
- Tarjeta de débito: código 21.
- Cuenta corriente: código 6.
- Otros: código 99.

Pero en el flujo real de impresión (`VMPOS.ImprimirTicket`) **solo se llama a `CargarPagoEfectivo`**, sin importar si la venta se cobró con tarjeta, billetera o cuenta corriente.

Consecuencia:

- El ticket fiscal puede registrar como efectivo una venta cobrada con tarjeta.
- Los métodos de tarjeta/cuenta corriente existen pero están sin usar.
- No hay pagos divididos: se registra un solo pago.
- El JSON y la base vieja sí guardan `FormaDePagoCompleta`, pero la impresora no recibe esa información.

Esto debe corregirse en el nuevo POS.

### 3.6 Cierre de comprobante y numeración

Antes de imprimir, el POS consulta el último número con:

```text
ConsultarNumeroComprobanteUltimo(tipoComprobante, ...)
```

Luego calcula el próximo número y lo guarda en `Venta.TipoTicketActual.UltimoNumeroComprobante`.

Pero:

- No se consulta el número real después de `CerrarComprobante()`.
- El número que se guarda en el JSON es el **número predicho**, no una confirmación de la impresora.
- Si la impresora falla, el JSON igual queda con un número.
- Si no hay conexión, se usa un número sintético basado en la fecha/hora (`yyMMddHHmmss`).

La DLL expone métodos que el POS viejo no usa:

- `ConsultarNumeroComprobanteActual`
- `ConsultarNumeroComprobanteUltimo`
- `ConsultarVersionDll`
- `DescargarPeriodoPendiente`
- `EnviarComando`
- `ComenzarLog`, `DetenerLog`, `PausarLog`, `ReanudarLog`

El agente nuevo debería usar `ConsultarNumeroComprobanteActual` o el último número para reconciliar después de cada cierre.

### 3.7 Cierres X y Z

El POS llama a:

- `ImprimirCierreX()`
- `ImprimirCierreZ()`

Pero:

- Si la impresora no conecta, el código muestra un mensaje pero **no retorna**; sigue y genera el JSON del cierre.
- Si la impresora devuelve error, también sigue.
- El número de cierre se genera como `díaDelAño + HHmmss`, no se lee de la impresora.
- El cierre se calcula desde los JSON locales, no desde los totales de la impresora.
- `SubirCierres()` busca archivos `C*.json` en `JSON/Ventas`, pero los cierres se escriben en `JSON/Cierres`. Por lo tanto, **es probable que los cierres nunca se suban**.
- `GetUltimoCierreX/Z` también lee los JSON locales, no la impresora.

Esto es un punto crítico para la reconciliación fiscal.

### 3.8 Errores

`Resultado` guarda el código devuelto por la DLL.

`RegistrarDescripcionError` intenta usar `ConsultarDescripcionDeError`, pero el propio código tiene el comentario `NO ANDA`. Es probable que las descripciones de error no estén disponibles o no se estén usando bien.

Hay un caso especial: código **2500** indica que hace falta un Cierre Z. El POS cancela el ticket, genera un Z, reinicia y reintenta.

---

## 4. Persistencia y sincronización

### 4.1 Venta en JSON

El flujo de `ImprimirTicket` es:

1. Validar venta.
2. Obtener último número de comprobante.
3. Clonar la venta.
4. **Escribir el JSON en segundo plano** con `Task.Run(() => GenerarJsonVenta(copiaVenta))`.
5. Si no se imprime, reiniciar y salir.
6. Si se imprime, abrir comprobante, cargar ítems, subtotal, descuento, pago efectivo y cerrar.

Problemas:

- El JSON se escribe **antes** de imprimir.
- No se espera a que termine la escritura.
- Si falla la impresora, la venta ya quedó registrada.
- El nombre es `V-yyyyMMddHHmmss.json`, con precisión de segundos.
- Dos ventas en el mismo segundo pueden sobrescribirse.
- La escritura no es atómica: no usa archivo temporal + rename.
- No hay UUID ni estado fiscal en el JSON.

### 4.2 Subida a la base vieja

`Monitoreo` ejecuta cada 5 minutos:

- `ControlVenta.InsertarVentas()`
- `ControlCierreDeCaja.SubirCierres()`
- `ControlVenta.SubirRecibos()`
- Actualización diaria de listas entre 00:00 y 01:00.

`InsertarVentas()`:

1. Abre conexión SSH y MySQL.
2. Busca `V-*.json` en `JSON/Ventas`.
3. Deserializa cada venta.
4. Inserta en `pos_movimiento`, `stock_movimiento`, `pos_linea`, `stock_movimiento_linea`, `pos_linea_bi`.
5. Actualiza `stock_actual.cantidad_pv{N}`.
6. Hace commit.
7. Mueve el archivo a `VentasProcesadas`.

Problemas:

- No hay idempotencia por UUID.
- Si el proceso se corta después del commit y antes del `Move`, el archivo se vuelve a procesar y se duplica.
- Si falla, el archivo se renombra con prefijo `E` (`EV-...json`).
- Los archivos `EV-` se cuentan, pero no se reintentan automáticamente.
- La inserción no tiene una clave de deduplicación explícita.
- El número de documento que se inserta es el número predicho, no el confirmado por la impresora.
- `pago_cliente` guarda `PagaCliente` y `vuelto_cliente` se fuerza a 0.
- El descuento general guardado solo incluye descuento general + promo; no incluye minorista ni descuento por efectivo.
- La actualización de stock usa `cantidad_pv{N}` y ajusta por `PesoNeto` en productos por peso; hay que validar esa conversión.

### 4.3 Base vieja

La conexión se hace por túnel SSH a MySQL:

- Host local `127.0.0.1`.
- Puerto reenviado al MySQL remoto.
- Base `workingdb` (o `workingdb2` para pruebas).
- Usuario `root`.

Tablas observadas en el código:

- `pos_movimiento`
- `pos_linea`
- `stock_movimiento`
- `stock_movimiento_linea`
- `stock_actual`
- `pos_linea_bi`
- `lista_documentos_fiscales`
- `res_usuario`
- `pos_punto_de_venta`
- `tercero_tercero`
- `tercero_direccion`
- `producto_producto`
- `producto_marca`
- `producto_clasificacion`
- `precio_actual`

### 4.4 Modo offline existente

El POS viejo ya tiene un modo offline básico:

- Productos: archivo `P-*.json` en `JSON/Productos`.
- Clientes: `ListaClientes.json`.
- Documentos fiscales, estados y unidades: `JSON/Varios`.
- Último usuario: `UltimoUsuario.json`.
- Si `Usuario.OnLine = false`, carga las listas offline.
- El stock offline sale de `stock_actual.cantidad_deposito`, no del stock por punto de venta.
- Las promociones no se cargan offline.
- La actualización de listas se hace entre las 00:00 y 01:00.
- La caché de productos guarda solo el último archivo y borra los anteriores.
- Las listas se escriben directamente, sin escritura atómica.

Esto confirma que el enfoque local-first es viable, pero la implementación actual es frágil.

---

## 5. Hallazgos críticos

| Severidad | Hallazgo | Impacto |
|---|---|---|
| Crítica | Credenciales SSH, MySQL root y FTP hardcodeadas en el código | Cualquiera con acceso al repositorio puede comprometer la infraestructura |
| Crítica | Contraseñas de usuario guardadas en settings y login offline sin validar | Acceso no autorizado a la caja |
| Crítica | Auto-update por FTP con validación de certificado desactivada | Riesgo de actualización maliciosa |
| Alta | JSON de venta escrito antes de imprimir y sin esperar | Ventas registradas sin ticket fiscal |
| Alta | Número fiscal predicho, no confirmado | Desfase entre ERP, JSON y comprobante real |
| Alta | Pago siempre enviado como efectivo | Ticket fiscal incorrecto |
| Alta | IVA hardcodeado al 21% | Incorrecto para 10.5%, exentos y percepciones |
| Alta | Productos por peso con unidad genérica | Ticket fiscal incorrecto |
| Alta | Sin idempotencia en la subida | Ventas duplicadas |
| Alta | Cierres calculados desde JSON, no desde la impresora | Cierres fiscales inconsistentes |
| Media | Cierres no se suben por ruta incorrecta | Falta de trazabilidad |
| Media | Cierres se generan aunque falle la impresora | Cierre falso |
| Media | Número de cierre sintético | No coincide con la impresora |
| Media | Comprobante asociado fijo en facturas | Posible error fiscal |
| Media | Escritura de JSON no atómica y por segundos | Pérdida o sobrescritura |
| Media | Stock offline no es por punto de venta | Stock incorrecto |
| Baja | Descripciones de error no confiables | Diagnóstico difícil |
| Baja | MVVM parcial y código duplicado | Mantenimiento costoso |

---

## 6. Qué conviene reutilizar

### 6.1 DLL y firmas P/Invoke

Se puede reutilizar:

- `EpsonFiscalInterface.dll` versión 2.6.0.
- Las declaraciones `[DllImport]`.
- Las constantes de documentos, IVA, pagos y unidades.
- La secuencia de conexión y emisión.

El agente nuevo debe compilar para **x86**. No se debe intentar cargar la DLL en un proceso x64.

### 6.2 Flujo fiscal

Sirve como referencia:

- `Inicializar` / `Conectar`.
- `AbrirComprobante`.
- `ImprimirItem`.
- `ImprimirSubtotal`.
- `CargarAjuste`.
- `CargarPago`.
- `CerrarComprobante`.
- `ImprimirCierreX/Z`.
- `CargarDatosCliente`.
- `CargarComprobanteAsociado`.

### 6.3 Concepto de caché offline

La idea de cachear productos, clientes y documentos es correcta. Se debe reemplazar el JSON por SQLite con versiones y escritura atómica.

### 6.4 Diagnóstico

La DLL tiene herramientas que el POS viejo no usa y que el agente nuevo debería aprovechar:

- `ComenzarLog(true)` para capturar tramas.
- `ConsultarVersionDll`.
- `ConsultarNumeroComprobanteActual`.
- `ConsultarNumeroComprobanteUltimo`.
- `DescargarPeriodoPendiente`.
- `EnviarComando`.

---

## 7. Qué rediseñar

### 7.1 Persistencia

- SQLite local en el agente.
- Venta + líneas + pagos + documento fiscal + evento de outbox en una sola transacción.
- UUID generado localmente.
- Estado fiscal explícito: `pending`, `printed`, `failed`, `unknown`.
- No usar archivos por venta ni nombres por segundo.

### 7.2 Impresión

- Guardar primero, imprimir después.
- Confirmar el número real después de `CerrarComprobante`.
- Si hay timeout, consultar el último comprobante antes de reintentar.
- No reintentar automáticamente un cierre ambiguo.
- Enviar el método de pago correcto y permitir pagos divididos.
- Enviar la alícuota real y la unidad de medida correcta.
- Soportar 21%, 10.5%, exento y percepciones si el negocio lo requiere.

### 7.3 Cierres

- Obtener el número y los totales del cierre desde la impresora.
- Guardar el cierre real.
- Reconciliar contra ventas locales.
- No generar un cierre si la impresora falló.
- Corregir la ruta de subida.

### 7.4 Seguridad

- Sacar credenciales del código.
- Rotar las credenciales expuestas.
- Usar variables de entorno o un almacén de secretos.
- Hashear contraseñas.
- No guardar contraseñas en settings.
- Validar credenciales offline contra un hash local.
- Firmar el auto-update y usar HTTPS.
- No desactivar la validación de certificados.

### 7.5 Sincronización

- Outbox con UUID.
- Idempotencia en el ERP.
- Reintentos con backoff.
- Acuses.
- Estado de cola visible.
- No mover archivos como mecanismo de confirmación.

---

## 8. Impacto en el plan local-first

El análisis confirma varias decisiones del plan:

- El agente debe ser **C# x86** por la DLL nativa.
- El controlador fiscal puede operar offline.
- El POS necesita una caché local de catálogo.
- La impresora debe ser la fuente de verdad del documento fiscal.
- El ERP debe reconciliar, no confiar ciegamente en el POS.

También agrega requisitos nuevos:

- El agente debe consultar el número real después de imprimir.
- El estado `unknown` es obligatorio.
- El pago y el IVA deben modelarse correctamente desde el inicio.
- La seguridad del POS legado no se puede heredar.
- Los cierres deben salir de la impresora, no de los JSON.

---

## 9. Mapeo de datos legado → ERP nuevo

### 9.1 Ventas

| Legado | Nuevo | Observación |
|---|---|---|
| `pos_movimiento.id` | `pos_sales.legacy_id` | Ya usado por el importador |
| `fecha_movimiento` | `sale_date` | |
| `tipo_documento` | `ticket_type` | Nombre del documento |
| `letra_documento` | — | Puede derivarse del tipo |
| `numero_punto_venta` | `pos_locations.legacy_pos_number` | |
| `numero_documento` | `ticket_number` | **Cuidado: puede ser el número predicho** |
| `tercero` | customer / legacy customer | |
| `usuario` | `created_by` | |
| `subtotal` | `subtotal` | En el legado es neto |
| `descuento` | `discount_total` | No incluye todos los descuentos |
| `iva` | `tax_total` | |
| `total` | `total` | |
| `pago_cliente` | payment amount | |
| `vuelto_cliente` | — | Siempre 0 en el legado |
| `id_documento` | fiscal code | AFIP |
| `forma_pago` | payment method | Texto |

### 9.2 Líneas

| Legado | Nuevo |
|---|---|
| `pos_linea.id` | `pos_sale_items.legacy_id` |
| `pos_movimiento` | `sale_id` |
| `producto` | `product_id` / `legacy_product_id` |
| `nombre_producto` | `description` |
| `cantidad` | `quantity` |
| `precio_unitario` | `unit_price` |
| `descuento` | `discount` |
| `subtotal` | `line_total` |

### 9.3 Stock

El legado actualiza:

- `stock_movimiento`
- `stock_movimiento_linea`
- `stock_actual.cantidad_pv{N}`

El ERP nuevo usa un modelo distinto (`stock_movements`, `products.stock_qty`). No conviene copiar el esquema viejo; hay que mapear movimientos y reconciliar.

### 9.4 Cierres

| Legado | Nuevo |
|---|---|
| `CierreDeCaja.TipoCierre` | closure type |
| `NumeroCierreX/Z` | closure number |
| `TotalDinero` | total |
| `FechaCierre` | date |
| `Usuario` | user |

Pero el número de cierre legado es sintético, no el de la impresora.

---

## 10. Próximos pasos recomendados

1. **Seguridad inmediata**
   - Rotar credenciales SSH, MySQL y FTP.
   - Sacar las credenciales del código.
   - No distribuir la carpeta `bin` con datos reales.

2. **Prueba de concepto con la DLL**
   - Crear una consola C# x86 mínima.
   - Cargar `EpsonFiscalInterface.dll`.
   - Consultar `ConsultarVersionDll`.
   - Configurar COM, conectar y consultar estado.
   - Activar `ComenzarLog(true)` y capturar tramas.
   - Consultar último número y número actual.

3. **Captura de flujo real**
   - Emitir un ticket consumidor final.
   - Emitir una factura A/B.
   - Emitir una nota de crédito.
   - Generar X y Z.
   - Comparar ticket impreso, JSON, base vieja y números de la impresora.

4. **Definir reglas fiscales**
   - Alícuotas reales.
   - Unidad de medida por producto.
   - Métodos de pago y pagos divididos.
   - Comprobante asociado.
   - Percepciones e impuestos internos.

5. **Construir el agente nuevo**
   - SQLite.
   - Outbox.
   - Estado fiscal.
   - Reconciliación.
   - Interfaz con el ERP.

6. **Reconciliar datos históricos**
   - Comparar ventas importadas contra JSON y base vieja.
   - Detectar números predichos que no coincidan con la impresora.
   - Revisar cierres no subidos.

---

## 11. Preguntas abiertas

1. ¿El modelo exacto es Epson TM-T900FA? ¿Qué firmware tiene?
2. ¿La DLL 2.6.0 tiene licencia para redistribuirse dentro del agente nuevo?
3. ¿Por qué se usa el comprobante asociado fijo `083-00001-00000027`?
4. ¿Los pagos con tarjeta se registran intencionalmente como efectivo en la impresora?
5. ¿Se usan ventas al 10.5%, exentas o con percepciones?
6. ¿Los productos por peso se imprimen con unidad kilogramo o unidad genérica?
7. ¿Los cierres X/Z se están subiendo realmente?
8. ¿Qué tabla/campo de la base vieja se considera autoritativo para el número fiscal?
9. ¿Cómo se reconcilian hoy las ventas offline con la impresora?
10. ¿Se puede cambiar el formato del puerto COM a `COM3` o la DLL espera `3`?
11. ¿El auto-update por FTP se sigue usando?
12. ¿Hay impresoras de repuesto o entorno de prueba?

---

## 12. Anexo: funciones nativas disponibles

Declaradas en `ControlImpresoraFiscal.cs`:

- `ConfigurarVelocidad(int)`
- `ConfigurarPuerto(string)`
- `Conectar()`
- `Desconectar()`
- `ReConectar()`
- `Cancelar()`
- `AbrirComprobante(int)`
- `CargarTextoExtra(string)`
- `ImprimirItem(...)`
- `ImprimirTextoLibre(string)`
- `CargarPago(...)`
- `ImprimirSubtotal()`
- `CerrarComprobante()`
- `ConsultarVersionDll(...)`
- `ImprimirCierreX()`
- `ImprimirCierreZ()`
- `DescargarPeriodoPendiente(string)`
- `EnviarComando(string)`
- `ComenzarLog(bool)`
- `DetenerLog()`
- `PausarLog()`
- `ReanudarLog()`
- `ConsultarNumeroComprobanteUltimo(...)`
- `ConsultarNumeroComprobanteActual(...)`
- `CargarDatosCliente(...)`
- `CargarComprobanteAsociado(string)`
- `CargarAjuste(...)`
- `ConsultarDescripcionDeError(...)`

Varias de estas funciones no se usan en el POS viejo y son clave para el agente nuevo.
