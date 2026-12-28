using System.Globalization;
using System.Text;
using Microsoft.Extensions.Options;
using MySqlConnector;
using Renci.SshNet;
using Renci.SshNet.Common;

namespace Werp.ScaleMonitor;

public sealed class RemoteUploader
{
    private readonly RemoteOptions _remote;
    private readonly LocalStore _localStore;
    private readonly string _monitorName;

    public RemoteUploader(IOptions<MonitorOptions> options, LocalStore localStore)
    {
        _remote = options.Value.Remote;
        _localStore = localStore;
        _monitorName = Environment.MachineName;
    }

    public async Task UploadAndHeartbeatAsync(
        IReadOnlyList<OutboxRecord> pending,
        SourceCursor cursor,
        CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(_remote.SshHost) || string.IsNullOrWhiteSpace(_remote.SshUser))
        {
            throw new InvalidOperationException("Monitor:Remote SSH settings are not configured.");
        }
        if (string.IsNullOrWhiteSpace(_remote.MySqlUser) || string.IsNullOrWhiteSpace(_remote.MySqlDatabase))
        {
            throw new InvalidOperationException("Monitor:Remote MySQL settings are not configured.");
        }

        var keys = pending.Select(row => row.SourceKey).ToList();
        try
        {
            using var ssh = new SshClient(BuildSshConnectionInfo());
            ssh.KeepAliveInterval = TimeSpan.FromSeconds(60);
            await Task.Run(() => ssh.Connect(), cancellationToken);

            var forwarded = new ForwardedPortLocal("127.0.0.1", 0, _remote.MySqlHost, (uint)_remote.MySqlPort);
            ssh.AddForwardedPort(forwarded);
            forwarded.Start();
            try
            {
                var connectionString = new MySqlConnectionStringBuilder
                {
                    Server = "127.0.0.1",
                    Port = forwarded.BoundPort,
                    UserID = _remote.MySqlUser,
                    Password = _remote.MySqlPassword,
                    Database = _remote.MySqlDatabase,
                    ConnectionTimeout = 15,
                    DefaultCommandTimeout = 60,
                    SslMode = MySqlSslMode.None,
                    AllowUserVariables = true,
                }.ConnectionString;

                await using var conn = new MySqlConnection(connectionString);
                await conn.OpenAsync(cancellationToken);

                if (pending.Count > 0)
                {
                    await InsertRowsAsync(conn, pending, cancellationToken);
                    await _localStore.MarkSentAsync(keys, cancellationToken);
                    MonitorLog.Info($"Subidos {pending.Count} registro(s) a scale_inbox.");
                }

                var pendingCount = await _localStore.GetPendingCountAsync(cancellationToken);
                await UpdateHeartbeatAsync(conn, cursor, pending.Count > 0, pendingCount, cancellationToken);
            }
            finally
            {
                if (forwarded.IsStarted) forwarded.Stop();
            }
            if (ssh.IsConnected) ssh.Disconnect();
        }
        catch (Exception ex)
        {
            MonitorLog.Error($"No se pudo subir a MySQL remoto: {ex.Message}", ex);
            await _localStore.MarkFailedAsync(keys, ex.Message, cancellationToken).ConfigureAwait(false);
            throw;
        }
    }

    private ConnectionInfo BuildSshConnectionInfo()
    {
        var methods = new List<AuthenticationMethod>();
        if (!string.IsNullOrWhiteSpace(_remote.SshPrivateKeyPath))
        {
            var keyFile = string.IsNullOrEmpty(_remote.SshPassphrase)
                ? new PrivateKeyFile(_remote.SshPrivateKeyPath)
                : new PrivateKeyFile(_remote.SshPrivateKeyPath, _remote.SshPassphrase);
            methods.Add(new PrivateKeyAuthenticationMethod(_remote.SshUser, keyFile));
        }
        if (!string.IsNullOrWhiteSpace(_remote.SshPassword))
        {
            methods.Add(new PasswordAuthenticationMethod(_remote.SshUser, _remote.SshPassword));
        }
        if (methods.Count == 0)
        {
            throw new InvalidOperationException("Configure Monitor:Remote:SshPrivateKeyPath or SshPassword.");
        }
        return new ConnectionInfo(
            _remote.SshHost,
            _remote.SshPort > 0 ? _remote.SshPort : 22,
            _remote.SshUser,
            methods.ToArray());
    }

    private static async Task InsertRowsAsync(MySqlConnection conn, IReadOnlyList<OutboxRecord> rows, CancellationToken cancellationToken)
    {
        const int chunkSize = 100;
        await using var tx = await conn.BeginTransactionAsync(cancellationToken);
        for (var offset = 0; offset < rows.Count; offset += chunkSize)
        {
            var chunk = rows.Skip(offset).Take(chunkSize).ToList();
            var sql = new StringBuilder();
            sql.Append("INSERT INTO scale_inbox (source_key, source_timestamp, article_number, article_name, batch_number, use_by_date, actual_net_weight, printed_net_weight, sales_price, unit_price, label_numerator, total_numerator_1, total_numerator_2, label_mode, raw_json) VALUES ");
            await using var cmd = conn.CreateCommand();
            cmd.Transaction = tx;
            for (var i = 0; i < chunk.Count; i++)
            {
                if (i > 0) sql.Append(',');
                sql.Append($"(@k{i}, @ts{i}, @an{i}, @nm{i}, @bt{i}, @ub{i}, @aw{i}, @pw{i}, @sp{i}, @up{i}, @ln{i}, @t1{i}, @t2{i}, @lm{i}, @rj{i})");
                var row = chunk[i];
                cmd.Parameters.AddWithValue($"@k{i}", row.SourceKey);
                cmd.Parameters.AddWithValue($"@ts{i}", row.SourceTimestamp);
                cmd.Parameters.AddWithValue($"@an{i}", row.ArticleNumber ?? (object)DBNull.Value);
                cmd.Parameters.AddWithValue($"@nm{i}", row.ArticleName ?? (object)DBNull.Value);
                cmd.Parameters.AddWithValue($"@bt{i}", row.BatchNumber ?? (object)DBNull.Value);
                cmd.Parameters.AddWithValue($"@ub{i}", row.UseByDate ?? (object)DBNull.Value);
                cmd.Parameters.AddWithValue($"@aw{i}", row.ActualNetWeight);
                cmd.Parameters.AddWithValue($"@pw{i}", row.PrintedNetWeight);
                cmd.Parameters.AddWithValue($"@sp{i}", row.SalesPrice);
                cmd.Parameters.AddWithValue($"@up{i}", row.UnitPrice);
                cmd.Parameters.AddWithValue($"@ln{i}", row.LabelNumerator ?? (object)DBNull.Value);
                cmd.Parameters.AddWithValue($"@t1{i}", row.TotalNumerator1 ?? (object)DBNull.Value);
                cmd.Parameters.AddWithValue($"@t2{i}", row.TotalNumerator2 ?? (object)DBNull.Value);
                cmd.Parameters.AddWithValue($"@lm{i}", row.LabelMode ?? (object)DBNull.Value);
                cmd.Parameters.AddWithValue($"@rj{i}", row.RawJson ?? (object)DBNull.Value);
            }
            sql.Append(" ON DUPLICATE KEY UPDATE source_key = VALUES(source_key)");
            cmd.CommandText = sql.ToString();
            await cmd.ExecuteNonQueryAsync(cancellationToken);
        }
        await tx.CommitAsync(cancellationToken);
    }

    private async Task UpdateHeartbeatAsync(
        MySqlConnection conn,
        SourceCursor cursor,
        bool uploaded,
        int pendingCount,
        CancellationToken cancellationToken)
    {
        await using var cmd = conn.CreateCommand();
        cmd.CommandText = @"
INSERT INTO scale_monitor_state
    (id, monitor_name, last_source_key, last_source_timestamp, last_label_numerator,
     last_heartbeat_at, last_upload_at, last_error, pending_local_rows)
VALUES
    (1, @name, @source_key, @source_timestamp, @label_numerator,
     NOW(), @upload_at, NULL, @pending)
ON DUPLICATE KEY UPDATE
    monitor_name = VALUES(monitor_name),
    last_source_key = VALUES(last_source_key),
    last_source_timestamp = VALUES(last_source_timestamp),
    last_label_numerator = VALUES(last_label_numerator),
    last_heartbeat_at = NOW(),
    last_upload_at = COALESCE(VALUES(last_upload_at), last_upload_at),
    last_error = NULL,
    pending_local_rows = VALUES(pending_local_rows)";
        var hasCursor = !string.IsNullOrWhiteSpace(cursor.LastSourceKey);
        cmd.Parameters.AddWithValue("@name", _monitorName);
        cmd.Parameters.AddWithValue("@source_key", cursor.LastSourceKey ?? (object)DBNull.Value);
        cmd.Parameters.AddWithValue("@source_timestamp", hasCursor ? cursor.LastTimestamp : (object)DBNull.Value);
        cmd.Parameters.AddWithValue("@label_numerator", hasCursor ? cursor.LastLabelNumerator : (object)DBNull.Value);
        cmd.Parameters.AddWithValue("@upload_at", uploaded ? DateTime.Now : (object)DBNull.Value);
        cmd.Parameters.AddWithValue("@pending", pendingCount);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }
}
