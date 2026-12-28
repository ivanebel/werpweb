namespace Werp.ScaleMonitor;

public static class MonitorLog
{
    private static readonly object Sync = new();
    private static string? _logFile;

    public static void Configure(string directory)
    {
        Directory.CreateDirectory(directory);
        _logFile = Path.Combine(directory, $"scale-monitor-{DateTime.Now:yyyy-MM}.log");
    }

    public static void Info(string message) => Write("INFO", message, null);

    public static void Warn(string message) => Write("WARN", message, null);

    public static void Error(string message, Exception? exception = null) => Write("ERROR", message, exception);

    private static void Write(string level, string message, Exception? exception)
    {
        var line = $"{DateTime.Now:yyyy-MM-dd HH:mm:ss.fff} [{level}] {message}";
        if (exception != null) line += Environment.NewLine + exception;
        Console.WriteLine(line);
        if (string.IsNullOrWhiteSpace(_logFile)) return;
        try
        {
            lock (Sync)
            {
                File.AppendAllText(_logFile, line + Environment.NewLine);
            }
        }
        catch
        {
            // Logging must never stop the service.
        }
    }
}
