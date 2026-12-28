using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;

namespace Werp.ScaleMonitor;

public sealed class MonitorWorker : BackgroundService
{
    private readonly SqlServerSource _source;
    private readonly LocalStore _localStore;
    private readonly RemoteUploader _uploader;
    private readonly MonitorOptions _options;

    public MonitorWorker(
        SqlServerSource source,
        LocalStore localStore,
        RemoteUploader uploader,
        IOptions<MonitorOptions> options)
    {
        _source = source;
        _localStore = localStore;
        _uploader = uploader;
        _options = options.Value;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        MonitorLog.Info("Werp Scale Monitor iniciado.");
        await _localStore.InitializeAsync(stoppingToken);

        var readLoop = ReadLoopAsync(stoppingToken);
        var uploadLoop = UploadLoopAsync(stoppingToken);
        await Task.WhenAll(readLoop, uploadLoop);
        MonitorLog.Info("Werp Scale Monitor detenido.");
    }

    private async Task ReadLoopAsync(CancellationToken cancellationToken)
    {
        var pollDelay = TimeSpan.FromSeconds(Math.Max(2, _options.Sync.PollSeconds));
        while (!cancellationToken.IsCancellationRequested)
        {
            try
            {
                var cursor = await _localStore.GetCursorAsync(cancellationToken);
                var batches = 0;
                while (batches < Math.Max(1, _options.Sync.MaxBatchesPerCycle) && !cancellationToken.IsCancellationRequested)
                {
                    var rows = await _source.ReadBatchAsync(cursor, _options.SqlServer, cancellationToken);
                    if (rows.Count == 0) break;

                    var last = rows[^1];
                    var nextCursor = new SourceCursor
                    {
                        LastTimestamp = last.Timestamp,
                        LastLabelNumerator = last.LabelNumerator ?? cursor.LastLabelNumerator,
                        LastSourceKey = last.SourceKey,
                    };

                    await _localStore.SaveBatchAsync(rows, nextCursor, cancellationToken);
                    cursor = nextCursor;
                    batches += 1;
                    MonitorLog.Info($"Guardados localmente {rows.Count} registro(s) de balanza (lote {batches}).");
                    if (rows.Count < Math.Max(1, _options.SqlServer.BatchSize)) break;
                }
                await _localStore.PurgeSentAsync(cancellationToken);
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                break;
            }
            catch (Exception ex)
            {
                MonitorLog.Error($"Error leyendo SQL Server: {ex.Message}", ex);
            }

            try
            {
                await Task.Delay(pollDelay, cancellationToken);
            }
            catch (OperationCanceledException)
            {
                break;
            }
        }
    }

    private async Task UploadLoopAsync(CancellationToken cancellationToken)
    {
        var uploadDelay = TimeSpan.FromSeconds(Math.Max(2, _options.Sync.UploadSeconds));
        var batchSize = Math.Max(1, _options.Sync.BatchSize);

        while (!cancellationToken.IsCancellationRequested)
        {
            try
            {
                var batches = 0;
                while (batches < Math.Max(1, _options.Sync.MaxBatchesPerCycle) && !cancellationToken.IsCancellationRequested)
                {
                    var pending = await _localStore.LoadPendingAsync(batchSize, cancellationToken);
                    var cursor = await _localStore.GetCursorAsync(cancellationToken);
                    if (pending.Count == 0)
                    {
                        if (batches == 0)
                            await _uploader.UploadAndHeartbeatAsync(pending, cursor, cancellationToken);
                        break;
                    }
                    await _uploader.UploadAndHeartbeatAsync(pending, cursor, cancellationToken);
                    batches += 1;
                    if (pending.Count < batchSize) break;
                }
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                break;
            }
            catch (Exception ex)
            {
                MonitorLog.Error($"Error subiendo a MySQL remoto: {ex.Message}");
            }

            try
            {
                await Task.Delay(uploadDelay, cancellationToken);
            }
            catch (OperationCanceledException)
            {
                break;
            }
        }
    }
}
