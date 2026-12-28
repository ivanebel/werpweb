using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Data.SqlClient;

namespace Werp.ScaleMonitor;

public sealed class SourceCursor
{
    public DateTime LastTimestamp { get; set; } = new(1753, 1, 1);
    public long LastLabelNumerator { get; set; } = -1;
    public string? LastSourceKey { get; set; }
}

public sealed class SourceRecord
{
    public string SourceKey { get; set; } = "";
    public DateTime Timestamp { get; set; }
    public int? ArticleNumber { get; set; }
    public string? ArticleName { get; set; }
    public string? BatchNumber { get; set; }
    public DateTime? UseByDate { get; set; }
    public decimal ActualNetWeight { get; set; }
    public decimal PrintedNetWeight { get; set; }
    public decimal SalesPrice { get; set; }
    public decimal UnitPrice { get; set; }
    public long? LabelNumerator { get; set; }
    public long? TotalNumerator1 { get; set; }
    public long? TotalNumerator2 { get; set; }
    public int? LabelMode { get; set; }
    public string RawJson { get; set; } = "{}";
}

public sealed class SqlServerSource
{
    private const string Query = @"
SELECT TOP (@take)
       [Timestamp],
       [ArticleNumber],
       [ArticleName],
       [BatchNumber],
       [UseByDate],
       [ActualNetWeightValue],
       [PrintedNetWeightValue],
       [SalesPriceValue],
       [UnitPriceValue],
       [LabelNumerator],
       [TotalNumerator1],
       [TotalNumerator2],
       [LabelMode]
  FROM dbo.PackageRecord
 WHERE [Timestamp] >= @startTimestamp
   AND (
         [Timestamp] > @lastTimestamp
         OR ([Timestamp] = @lastTimestamp AND [LabelNumerator] > @lastLabel)
       )
 ORDER BY [Timestamp] ASC, [LabelNumerator] ASC";

    public async Task<IReadOnlyList<SourceRecord>> ReadBatchAsync(
        SourceCursor cursor,
        SqlServerOptions options,
        CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(options.ConnectionString))
        {
            throw new InvalidOperationException("Monitor:SqlServer:ConnectionString is not configured.");
        }

        var startTimestamp = ParseStartTimestamp(options);
        var take = Math.Max(1, Math.Min(5000, options.BatchSize));

        await using var conn = new SqlConnection(options.ConnectionString);
        await conn.OpenAsync(cancellationToken);

        await using var cmd = new SqlCommand(Query, conn);
        cmd.CommandTimeout = 60;
        cmd.Parameters.Add("@take", System.Data.SqlDbType.Int).Value = take;
        cmd.Parameters.Add("@startTimestamp", System.Data.SqlDbType.DateTime).Value = startTimestamp;
        cmd.Parameters.Add("@lastTimestamp", System.Data.SqlDbType.DateTime).Value = cursor.LastTimestamp;
        cmd.Parameters.Add("@lastLabel", System.Data.SqlDbType.BigInt).Value = cursor.LastLabelNumerator;

        var rows = new List<SourceRecord>();
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            var timestamp = ReadDateTime(reader, 0) ?? DateTime.MinValue;
            var articleNumber = ReadInt(reader, 1);
            var articleName = ReadString(reader, 2);
            var batchNumber = ReadString(reader, 3);
            var useByDate = ReadDateTime(reader, 4);
            var actualNetWeight = ReadDecimal(reader, 5);
            var printedNetWeight = ReadDecimal(reader, 6);
            var salesPrice = ReadDecimal(reader, 7);
            var unitPrice = ReadDecimal(reader, 8);
            var labelNumerator = ReadLong(reader, 9);
            var totalNumerator1 = ReadLong(reader, 10);
            var totalNumerator2 = ReadLong(reader, 11);
            var labelMode = ReadInt(reader, 12);

            var record = new SourceRecord
            {
                Timestamp = timestamp,
                ArticleNumber = articleNumber,
                ArticleName = articleName,
                BatchNumber = batchNumber,
                UseByDate = useByDate,
                ActualNetWeight = actualNetWeight,
                PrintedNetWeight = printedNetWeight,
                SalesPrice = salesPrice,
                UnitPrice = unitPrice,
                LabelNumerator = labelNumerator,
                TotalNumerator1 = totalNumerator1,
                TotalNumerator2 = totalNumerator2,
                LabelMode = labelMode,
            };
            record.SourceKey = BuildSourceKey(record);
            record.RawJson = JsonSerializer.Serialize(new
            {
                timestamp = record.Timestamp.ToString("yyyy-MM-dd HH:mm:ss.fff", CultureInfo.InvariantCulture),
                articleNumber = record.ArticleNumber,
                articleName = record.ArticleName,
                batchNumber = record.BatchNumber,
                useByDate = record.UseByDate?.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
                actualNetWeight = record.ActualNetWeight,
                printedNetWeight = record.PrintedNetWeight,
                salesPrice = record.SalesPrice,
                unitPrice = record.UnitPrice,
                labelNumerator = record.LabelNumerator,
                totalNumerator1 = record.TotalNumerator1,
                totalNumerator2 = record.TotalNumerator2,
                labelMode = record.LabelMode,
            });
            rows.Add(record);
        }
        return rows;
    }

    public static DateTime ParseStartTimestamp(SqlServerOptions options)
    {
        if (string.IsNullOrWhiteSpace(options.StartTimestamp)) return new DateTime(1753, 1, 1);
        if (DateTime.TryParse(
                options.StartTimestamp.Trim(),
                CultureInfo.InvariantCulture,
                DateTimeStyles.AllowWhiteSpaces | DateTimeStyles.AssumeLocal,
                out var parsed))
        {
            return DateTime.SpecifyKind(parsed, DateTimeKind.Unspecified);
        }
        throw new InvalidOperationException(
            "Monitor:SqlServer:StartTimestamp must use a valid date/time, for example 2026-12-28 00:00:00.");
    }

    private static string BuildSourceKey(SourceRecord record)
    {
        var raw = string.Join('|',
            record.Timestamp.ToString("yyyyMMddHHmmssfff", CultureInfo.InvariantCulture),
            record.LabelNumerator?.ToString(CultureInfo.InvariantCulture) ?? "",
            record.ArticleNumber?.ToString(CultureInfo.InvariantCulture) ?? "",
            record.TotalNumerator1?.ToString(CultureInfo.InvariantCulture) ?? "",
            record.TotalNumerator2?.ToString(CultureInfo.InvariantCulture) ?? "",
            record.ActualNetWeight.ToString("0.####", CultureInfo.InvariantCulture),
            record.PrintedNetWeight.ToString("0.####", CultureInfo.InvariantCulture),
            record.SalesPrice.ToString("0.##", CultureInfo.InvariantCulture));
        if (raw.Length <= 160) return raw;
        return Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(raw))).ToLowerInvariant();
    }

    private static string? ReadString(SqlDataReader reader, int ordinal)
    {
        if (reader.IsDBNull(ordinal)) return null;
        return Convert.ToString(reader.GetValue(ordinal), CultureInfo.InvariantCulture);
    }

    private static int? ReadInt(SqlDataReader reader, int ordinal)
    {
        if (reader.IsDBNull(ordinal)) return null;
        var value = reader.GetValue(ordinal);
        if (value is int i) return i;
        if (value is short s) return s;
        if (value is long l) return checked((int)l);
        if (value is decimal d) return decimal.ToInt32(d);
        if (value is string text && int.TryParse(text.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsed))
            return parsed;
        return Convert.ToInt32(value, CultureInfo.InvariantCulture);
    }

    private static long? ReadLong(SqlDataReader reader, int ordinal)
    {
        if (reader.IsDBNull(ordinal)) return null;
        var value = reader.GetValue(ordinal);
        if (value is long l) return l;
        if (value is int i) return i;
        if (value is decimal d) return decimal.ToInt64(d);
        if (value is string text && long.TryParse(text.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsed))
            return parsed;
        return Convert.ToInt64(value, CultureInfo.InvariantCulture);
    }

    private static decimal ReadDecimal(SqlDataReader reader, int ordinal)
    {
        if (reader.IsDBNull(ordinal)) return 0m;
        var value = reader.GetValue(ordinal);
        return value switch
        {
            decimal d => d,
            double dbl => Convert.ToDecimal(dbl, CultureInfo.InvariantCulture),
            float flt => Convert.ToDecimal(flt, CultureInfo.InvariantCulture),
            int i => i,
            long l => l,
            _ => Convert.ToDecimal(value, CultureInfo.InvariantCulture),
        };
    }

    private static DateTime? ReadDateTime(SqlDataReader reader, int ordinal)
    {
        if (reader.IsDBNull(ordinal)) return null;
        var value = reader.GetValue(ordinal);
        if (value is DateTime dt) return DateTime.SpecifyKind(dt, DateTimeKind.Unspecified);
        if (value is DateTimeOffset dto) return DateTime.SpecifyKind(dto.DateTime, DateTimeKind.Unspecified);
        if (DateTime.TryParse(
                Convert.ToString(value, CultureInfo.InvariantCulture),
                CultureInfo.InvariantCulture,
                DateTimeStyles.AllowWhiteSpaces,
                out var parsed))
        {
            return DateTime.SpecifyKind(parsed, DateTimeKind.Unspecified);
        }
        return null;
    }
}
