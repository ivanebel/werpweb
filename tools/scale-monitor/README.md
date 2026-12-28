# Werp Scale Monitor

Servicio local de Windows (.NET 8) que lee los registros nuevos de la balanza desde SQL Server y los envía al ERP pasando por una base SQLite local.

```text
SQL Server (BIZERBA_BRAIN2_Result)
        |
        v
Werp.ScaleMonitor (servicio Windows)
        |
        v
SQLite local (outbox)
        |
        v  SSH + MySQL
ERP MySQL (scale_inbox -> ERP importa a scale_records)
```

## Qué hace

- Lee `dbo.PackageRecord` desde SQL Server escuchando cambios por `(Timestamp, LabelNumerator)`, con `Timestamp` en hora local GMT-3.
- Guarda primero en SQLite local (`scale-monitor.db`), en una tabla `outbox` idempotente por `source_key`.
- Sube los pendientes a `scale_inbox` en la base MySQL del ERP a través de un túnel SSH.
- Mantiene un heartbeat y el estado en `scale_monitor_state`.
- Reintenta automáticamente si falla SQL Server, SSH o MySQL; los registros quedan en SQLite hasta que se confirman.
- No maneja stock, producción ni alertas: eso queda del lado del ERP.

## Configuración

Editar `appsettings.json` en la carpeta de instalación (o usar variables de entorno con prefijo `WERP_`, por ejemplo `WERP_Monitor__Remote__SshPrivateKeyPath`).

### SQL Server

```json
"SqlServer": {
  "ConnectionString": "Server=localhost,49711;Database=BIZERBA_BRAIN2_Result;Integrated Security=True;TrustServerCertificate=True;",
  "BatchSize": 500,
  "StartTimestamp": "",
  "StartLabelNumerator": 0
}
```

- `ConnectionString`: la cuenta que corre el servicio (por ejemplo `LocalSystem` o una cuenta dedicada) necesita permiso de lectura sobre `BIZERBA_BRAIN2_Result.dbo.PackageRecord`.
- `StartTimestamp`: opcional, formato `yyyy-MM-dd HH:mm:ss` en GMT-3. Si se deja vacío procesa todos los registros disponibles. Para una puesta en marcha sobre una base que ya tiene historia, configurar la fecha/hora de corte para no reimportar registros viejos.
- `StartLabelNumerator`: sólo se usa junto con `StartTimestamp`.

### SQLite local

Por defecto se guarda en `C:\ProgramData\WerpScaleMonitor\scale-monitor.db`, con logs en `C:\ProgramData\WerpScaleMonitor\logs`. Se puede cambiar con `Local:DatabasePath` y `Local:LogDirectory`. `RetentionDays` controla cuántos días se conservan los registros ya enviados en la copia local.

### SSH y MySQL

```json
"Remote": {
  "SshHost": "vps.example.com",
  "SshPort": 22,
  "SshUser": "scale_monitor",
  "SshPrivateKeyPath": "C:\\ProgramData\\WerpScaleMonitor\\id_ed25519",
  "SshPassphrase": "",
  "MySqlHost": "127.0.0.1",
  "MySqlPort": 3306,
  "MySqlUser": "scale_monitor",
  "MySqlPassword": "...",
  "MySqlDatabase": "werp_erp"
}
```

Se recomienda autenticación SSH por clave y un usuario MySQL dedicado, no `root`.

Permisos mínimos MySQL sugeridos:

```sql
CREATE USER 'scale_monitor'@'127.0.0.1' IDENTIFIED BY 'CAMBIAR';
GRANT SELECT, INSERT, UPDATE ON werp_erp.scale_inbox TO 'scale_monitor'@'127.0.0.1';
GRANT SELECT, INSERT, UPDATE ON werp_erp.scale_monitor_state TO 'scale_monitor'@'127.0.0.1';
FLUSH PRIVILEGES;
```

El ERP debe tener habilitada la ingesta:

```env
SCALE_INGEST_ENABLED=true
SCALE_SYNC_ENABLED=false
```

## Compilar y publicar

Desde `tools/scale-monitor`:

```powershell
dotnet publish -c Release -r win-x64 --self-contained true
```

Eso genera una carpeta `bin/Release/net8.0-windows/win-x64/publish` con el ejecutable y `appsettings.json`.

## Instalar como servicio de Windows

Ejecutar como administrador:

```powershell
sc.exe create WerpScaleMonitor binPath= "C:\ProgramData\WerpScaleMonitor\Werp.ScaleMonitor.exe" start= auto
sc.exe description WerpScaleMonitor "Monitor de registros de balanza Bizerba hacia WerpWeb ERP"
sc.exe failure WerpScaleMonitor reset= 86400 actions= restart/60000/restart/60000/restart/60000
sc.exe start WerpScaleMonitor
```

Para desinstalar:

```powershell
sc.exe stop WerpScaleMonitor
sc.exe delete WerpScaleMonitor
```

También se puede probar en consola antes de instalarlo:

```powershell
dotnet run --project tools/scale-monitor
```

## Notas

- Si SQL Server devuelve `Timestamp` con precisión distinta o `UseByDate` nulo, el lector ya maneja nulos y decimales de forma segura.
- Los registros con lote vacío se guardan normalmente; el ERP los detecta al importar `scale_inbox` y envía la alerta por Telegram según la configuración de notificaciones del ERP.
- Si un PLU no está asociado a ningún producto del ERP, el registro igual se importa con `product_id = NULL` y aparece como no vinculado; no se pierde.
- Un producto puede tener un PLU principal más PLUs adicionales cargados en la pantalla de Producto.
