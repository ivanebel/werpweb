using System.Globalization;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Options;

namespace Werp.ScaleMonitor;

public sealed class OutboxRecord
{
    public string SourceKey { get; set; } = "";
    public string SourceTimestamp { get; set; } = "";
    public int? ArticleNumber { get; set; }
    public string? ArticleName { get; set; }
    public string? BatchNumber { get; set; }
    public string? UseByDate { get; set; }
    public decimal ActualNetWeight { get; set; }
    public decimal PrintedNetWeight { get; set; }
    public decimal SalesPrice { get; set; }
    public decimal UnitPrice { get; set; }
    public long? LabelNumerator { get; set; }
    public long? TotalNumerator1 { get; set; }
    public long? TotalNumerator2 { get; set; }
    public int? LabelMode { get; set; }
    public string? RawJson { get; set; }
}

public sealed class LocalStore
{
    private readonly string _connectionString;
    private readonly SqlServerOptions _sqlOptions;
    private readonly LocalStoreOptions _localOptions;

    public LocalStore(IOptions<MonitorOptions> options)
    {
        _sqlOptions = options.Value.SqlServer;
        _localOptions = options.Value.Local;
        var path = _localOptions.ResolveDatabasePath();
        _connectionString = new SqliteConnectionStringBuilder
        {
            DataSource = path,
            ForeignKeys = true,
            DefaultTimeout = 30,
        }.ToString();
    }

    public async Task InitializeAsync(CancellationToken cancellationToken)
    {
        await using var conn = await OpenAsync(cancellationToken);
        await using var cmd = conn.CreateCommand();
        cmd.CommandText = @"
PRAGMA journal_mode=WAL;
PRAGMA synchronous=NORMAL;

CREATE TABLE IF NOT EXISTS source_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS outbox (
    source_key TEXT PRIMARY KEY,
    source_timestamp TEXT NOT NULL,
    article_number INTEGER NULL,
    article_name TEXT NULL,
    batch_number TEXT NULL,
    use_by_date TEXT NULL,
    actual_net_weight TEXT NOT NULL,
    printed_net_weight TEXT NOT NULL,
    sales_price TEXT NOT NULL,
    unit_price TEXT NOT NULL,
    label_numerator INTEGER NULL,
    total_numerator_1 INTEGER NULL,
    total_numerator_2 INTEGER NULL,
    label_mode INTEGER NULL,
    raw_json TEXT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT NULL,
    received_at TEXT NOT NULL,
    sent_at TEXT NULL
);

CREATE INDEX IF NOT EXISTS idx_outbox_status_received ON outbox (status, received_at);";
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    public async Task<SourceCursor> GetCursorAsync(CancellationToken cancellationToken)
    {
        await using var conn = await OpenAsync(cancellationToken);
        var rawTimestamp = await ReadStateAsync(conn, "last_timestamp", cancellationToken);
        var rawLabel = await ReadStateAsync(conn, "last_label_numerator", cancellationToken);
        var lastSourceKey = await ReadStateAsync(conn, "last_source_key", cancellationToken);

        if (rawTimestamp == null)
        {
            var start = SqlServerSource.ParseStartTimestamp(_sqlOptions);
            return new SourceCursor
            {
                LastTimestamp = start.AddSeconds(-1),
                LastLabelNumerator = -1,
                LastSourceKey = null,
            };
        }

        return new SourceCursor
        {
            LastTimestamp = DateTime.ParseExact(rawTimestamp, "yyyy-MM-dd HH:mm:ss.fff", CultureInfo.InvariantCulture, DateTimeStyles.None),
            LastLabelNumerator = long.TryParse(rawLabel, NumberStyles.Integer, CultureInfo.InvariantCulture, out var label) ? label : -1,
            LastSourceKey = lastSourceKey,
        };
    }

    public async Task SaveBatchAsync(IReadOnlyList<SourceRecord> records, SourceCursor cursor, CancellationToken cancellationToken)
    {
        if (records.Count == 0) return;
        await using var conn = await OpenAsync(cancellationToken);
        await using var tx = conn.BeginTransaction();

        var receivedAt = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss.fff", CultureInfo.InvariantCulture);
        foreach (var record in records)
        {
            await using var cmd = conn.CreateCommand();
            cmd.Transaction = tx;
            cmd.CommandText = @"
INSERT OR IGNORE INTO outbox
    (source_key, source_timestamp, article_number, article_name, batch_number, use_by_date,
     actual_net_weight, printed_net_weight, sales_price, unit_price, label_numerator,
     total_numerator_1, total_numerator_2, label_mode, raw_json, status, received_at)
VALUES
    ($source_key, $source_timestamp, $article_number, $article_name, $batch_number, $use_by_date,
     $actual_net_weight, $printed_net_weight, $sales_price, $unit_price, $label_numerator,
     $total_numerator_1, $total_numerator_2, $label_mode, $raw_json, 'pending', $received_at)";
            Add(cmd, "$source_key", record.SourceKey);
            Add(cmd, "$source_timestamp", record.Timestamp.ToString("yyyy-MM-dd HH:mm:ss.fff", CultureInfo.InvariantCulture));
            Add(cmd, "$article_number", record.ArticleNumber);
            Add(cmd, "$article_name", record.ArticleName);
            Add(cmd, "$batch_number", record.BatchNumber);
            Add(cmd, "$use_by_date", record.UseByDate?.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture));
            Add(cmd, "$actual_net_weight", record.ActualNetWeight.ToString("0.####", CultureInfo.InvariantCulture));
            Add(cmd, "$printed_net_weight", record.PrintedNetWeight.ToString("0.###", CultureInfo.InvariantCulture));
            Add(cmd, "$sales_price", record.SalesPrice.ToString("0.##", CultureInfo.InvariantCulture));
            Add(cmd, "$unit_price", record.UnitPrice.ToString("0.##", CultureInfo.InvariantCulture));
            Add(cmd, "$label_numerator", record.LabelNumerator);
            Add(cmd, "$total_numerator_1", record.TotalNumerator1);
            Add(cmd, "$total_numerator_2", record.TotalNumerator2);
            Add(cmd, "$label_mode", record.LabelMode);
            Add(cmd, "$raw_json", record.RawJson);
            Add(cmd, "$received_at", receivedAt);
            await cmd.ExecuteNonQueryAsync(cancellationToken);
        }

        await SetStateAsync(conn, tx, "last_timestamp", cursor.LastTimestamp.ToString("yyyy-MM-dd HH:mm:ss.fff", CultureInfo.InvariantCulture), cancellationToken);
        await SetStateAsync(conn, tx, "last_label_numerator", cursor.LastLabelNumerator.ToString(CultureInfo.InvariantCulture), cancellationToken);
        if (cursor.LastSourceKey != null)
            await SetStateAsync(conn, tx, "last_source_key", cursor.LastSourceKey, cancellationToken);

        await tx.CommitAsync(cancellationToken);
    }

    public async Task<IReadOnlyList<OutboxRecord>> LoadPendingAsync(int limit, CancellationToken cancellationToken)
    {
        await using var conn = await OpenAsync(cancellationToken);
        await using var cmd = conn.CreateCommand();
        cmd.CommandText = @"
SELECT source_key, source_timestamp, article_number, article_name, batch_number, use_by_date,
       actual_net_weight, printed_net_weight, sales_price, unit_price, label_numerator,
       total_numerator_1, total_numerator_2, label_mode, raw_json
  FROM outbox
 WHERE status = 'pending'
 ORDER BY received_at ASC, source_key ASC
 LIMIT $limit";
        cmd.Parameters.AddWithValue("$limit", Math.Max(1, limit));
        var rows = new List<OutboxRecord>();
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            rows.Add(new OutboxRecord
            {
                SourceKey = reader.GetString(0),
                SourceTimestamp = reader.GetString(1),
                ArticleNumber = ReadNullableInt(reader, 2),
                ArticleName = ReadNullableString(reader, 3),
                BatchNumber = ReadNullableString(reader, 4),
                UseByDate = ReadNullableString(reader, 5),
                ActualNetWeight = decimal.Parse(reader.GetString(6), CultureInfo.InvariantCulture),
                PrintedNetWeight = decimal.Parse(reader.GetString(7), CultureInfo.InvariantCulture),
                SalesPrice = decimal.Parse(reader.GetString(8), CultureInfo.InvariantCulture),
                UnitPrice = decimal.Parse(reader.GetString(9), CultureInfo.InvariantCulture),
                LabelNumerator = ReadNullableLong(reader, 10),
                TotalNumerator1 = ReadNullableLong(reader, 11),
                TotalNumerator2 = ReadNullableLong(reader, 12),
                LabelMode = ReadNullableInt(reader, 13),
                RawJson = ReadNullableString(reader, 14),
            });
        }
        return rows;
    }

    public async Task MarkSentAsync(IReadOnlyList<string> keys, CancellationToken cancellationToken)
    {
        if (keys.Count == 0) return;
        await using var conn = await OpenAsync(cancellationToken);
        await using var tx = conn.BeginTransaction();
        var sentAt = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss.fff", CultureInfo.InvariantCulture);
        foreach (var key in keys)
        {
            await using var cmd = conn.CreateCommand();
            cmd.Transaction = tx;
            cmd.CommandText = "UPDATE outbox SET status = 'sent', sent_at = $sent_at, attempts = attempts + 1, last_error = NULL WHERE source_key = $key";
            cmd.Parameters.AddWithValue("$sent_at", sentAt);
            cmd.Parameters.AddWithValue("$key", key);
            await cmd.ExecuteNonQueryAsync(cancellationToken);
        }
        await tx.CommitAsync(cancellationToken);
    }

    public async Task MarkFailedAsync(IReadOnlyList<string> keys, string error, CancellationToken cancellationToken)
    {
        if (keys.Count == 0) return;
        await using var conn = await OpenAsync(cancellationToken);
        await using var tx = conn.BeginTransaction();
        foreach (var key in keys)
        {
            await using var cmd = conn.CreateCommand();
            cmd.Transaction = tx;
            cmd.CommandText = "UPDATE outbox SET attempts = attempts + 1, last_error = $error WHERE source_key = $key AND status = 'pending'";
            cmd.Parameters.AddWithValue("$error", error.Length > 1000 ? error[..1000] : error);
            cmd.Parameters.AddWithValue("$key", key);
            await cmd.ExecuteNonQueryAsync(cancellationToken);
        }
        await tx.CommitAsync(cancellationToken);
    }

    public async Task<int> GetPendingCountAsync(CancellationToken cancellationToken)
    {
        await using var conn = await OpenAsync(cancellationToken);
        await using var cmd = conn.CreateCommand();
        cmd.CommandText = "SELECT COUNT(*) FROM outbox WHERE status = 'pending'";
        var value = await cmd.ExecuteScalarAsync(cancellationToken);
        return Convert.ToInt32(value, CultureInfo.InvariantCulture);
    }

    public async Task PurgeSentAsync(CancellationToken cancellationToken)
    {
        if (_localOptions.RetentionDays <= 0) return;
        var cutoff = DateTime.Now.AddDays(-_localOptions.RetentionDays).ToString("yyyy-MM-dd HH:mm:ss.fff", CultureInfo.InvariantCulture);
        await using var conn = await OpenAsync(cancellationToken);
        await using var cmd = conn.CreateCommand();
        cmd.CommandText = "DELETE FROM outbox WHERE status = 'sent' AND sent_at IS NOT NULL AND sent_at < $cutoff";
        cmd.Parameters.AddWithValue("$cutoff", cutoff);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    private async Task<SqliteConnection> OpenAsync(CancellationToken cancellationToken)
    {
        var conn = new SqliteConnection(_connectionString);
        await conn.OpenAsync(cancellationToken);
        return conn;
    }

    private static async Task<string?> ReadStateAsync(SqliteConnection conn, string key, CancellationToken cancellationToken)
    {
        await using var cmd = conn.CreateCommand();
        cmd.CommandText = "SELECT value FROM source_state WHERE key = $key";
        cmd.Parameters.AddWithValue("$key", key);
        var value = await cmd.ExecuteScalarAsync(cancellationToken);
        return value == null || value == DBNull.Value ? null : Convert.ToString(value, CultureInfo.InvariantCulture);
    }

    private static async Task SetStateAsync(SqliteConnection conn, SqliteTransaction tx, string key, string value, CancellationToken cancellationToken)
    {
        await using var cmd = conn.CreateCommand();
        cmd.Transaction = tx;
        cmd.CommandText = @"
INSERT INTO source_state (key, value) VALUES ($key, $value)
ON CONFLICT(key) DO UPDATE SET value = excluded.value";
        cmd.Parameters.AddWithValue("$key", key);
        cmd.Parameters.AddWithValue("$value", value);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    private static void Add(SqliteCommand cmd, string name, object? value)
    {
        cmd.Parameters.AddWithValue(name, value ?? DBNull.Value);
    }

    private static string? ReadNullableString(SqliteDataReader reader, int ordinal)
    {
        return reader.IsDBNull(ordinal) ? null : reader.GetString(ordinal);
    }

    private static int? ReadNullableInt(SqliteDataReader reader, int ordinal)
    {
        return reader.IsDBNull(ordinal) ? null : reader.GetInt32(ordinal);
    }

    private static long? ReadNullableLong(SqliteDataReader reader, int ordinal)
    {
        return reader.IsDBNull(ordinal) ? null : reader.GetInt64(ordinal);
    }
}
