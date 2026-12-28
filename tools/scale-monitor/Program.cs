using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Hosting.WindowsServices;
using Werp.ScaleMonitor;

var baseDirectory = AppContext.BaseDirectory;
Directory.SetCurrentDirectory(baseDirectory);

var builder = Host.CreateApplicationBuilder(args);
builder.Configuration.AddEnvironmentVariables(prefix: "WERP_");
builder.Services.AddWindowsService(options =>
{
    options.ServiceName = "WerpScaleMonitor";
});
builder.Services.Configure<MonitorOptions>(builder.Configuration.GetSection("Monitor"));
builder.Services.AddSingleton<LocalStore>();
builder.Services.AddSingleton<SqlServerSource>();
builder.Services.AddSingleton<RemoteUploader>();
builder.Services.AddHostedService<MonitorWorker>();

var bootstrapOptions = builder.Configuration.GetSection("Monitor").Get<MonitorOptions>() ?? new MonitorOptions();
MonitorLog.Configure(bootstrapOptions.Local.ResolveLogDirectory());

using var host = builder.Build();
await host.RunAsync();
