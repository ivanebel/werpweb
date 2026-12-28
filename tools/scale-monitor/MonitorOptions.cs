namespace Werp.ScaleMonitor;

public sealed class MonitorOptions
{
    public SqlServerOptions SqlServer { get; set; } = new();
    public LocalStoreOptions Local { get; set; } = new();
    public RemoteOptions Remote { get; set; } = new();
    public SyncOptions Sync { get; set; } = new();
}

public sealed class SqlServerOptions
{
    public string ConnectionString { get; set; } =
        "Server=localhost,49711;Database=BIZERBA_BRAIN2_Result;Integrated Security=True;TrustServerCertificate=True;";
    public int BatchSize { get; set; } = 500;
    public string StartTimestamp { get; set; } = "";
    public long StartLabelNumerator { get; set; } = 0;
}

public sealed class LocalStoreOptions
{
    public string DatabasePath { get; set; } = "";
    public string LogDirectory { get; set; } = "";
    public int RetentionDays { get; set; } = 30;

    public string ResolveDataDirectory()
    {
        var baseDir = Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData);
        if (string.IsNullOrWhiteSpace(baseDir)) baseDir = AppContext.BaseDirectory;
        return Path.Combine(baseDir, "WerpScaleMonitor");
    }

    public string ResolveDatabasePath()
    {
        if (!string.IsNullOrWhiteSpace(DatabasePath)) return Path.GetFullPath(DatabasePath);
        var directory = ResolveDataDirectory();
        Directory.CreateDirectory(directory);
        return Path.Combine(directory, "scale-monitor.db");
    }

    public string ResolveLogDirectory()
    {
        var directory = string.IsNullOrWhiteSpace(LogDirectory)
            ? Path.Combine(ResolveDataDirectory(), "logs")
            : Path.GetFullPath(LogDirectory);
        Directory.CreateDirectory(directory);
        return directory;
    }
}

public sealed class RemoteOptions
{
    public string SshHost { get; set; } = "";
    public int SshPort { get; set; } = 22;
    public string SshUser { get; set; } = "";
    public string SshPassword { get; set; } = "";
    public string SshPrivateKeyPath { get; set; } = "";
    public string SshPassphrase { get; set; } = "";
    public string MySqlHost { get; set; } = "127.0.0.1";
    public int MySqlPort { get; set; } = 3306;
    public string MySqlUser { get; set; } = "scale_monitor";
    public string MySqlPassword { get; set; } = "";
    public string MySqlDatabase { get; set; } = "werp_erp";
}

public sealed class SyncOptions
{
    public int PollSeconds { get; set; } = 30;
    public int UploadSeconds { get; set; } = 30;
    public int BatchSize { get; set; } = 500;
    public int MaxBatchesPerCycle { get; set; } = 20;
}
