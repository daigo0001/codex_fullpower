using System.Globalization;

var builder = WebApplication.CreateBuilder(args);
var app = builder.Build();

var version = Environment.GetEnvironmentVariable("LAB_VERSION") ?? "1.0";
var ready = !string.Equals(Environment.GetEnvironmentVariable("LAB_READY"), "false", StringComparison.OrdinalIgnoreCase);
var visitsEnabled = string.Equals(Environment.GetEnvironmentVariable("LAB_ENABLE_VISITS"), "true", StringComparison.OrdinalIgnoreCase);
const string visitsPath = "/data/visits.txt";
using var visitsGate = new SemaphoreSlim(1, 1);

app.MapGet("/", () => Results.Ok(new { app = "container-lab-api", version }));
app.MapGet("/healthz", () => Results.Ok(new { status = "alive" }));
app.MapGet("/readyz", () => ready ? Results.Ok(new { status = "ready" }) : Results.StatusCode(503));
app.MapGet("/visits", (CancellationToken token) => Visit(increment: false, token));
app.MapPost("/visits", (CancellationToken token) => Visit(increment: true, token));

await app.RunAsync();

async Task<IResult> Visit(bool increment, CancellationToken token)
{
    if (!visitsEnabled)
    {
        return Results.NotFound();
    }

    await visitsGate.WaitAsync(token);
    try
    {
        var visits = File.Exists(visitsPath)
            ? long.Parse(await File.ReadAllTextAsync(visitsPath, token), CultureInfo.InvariantCulture)
            : 0;

        if (increment)
        {
            visits++;
            var pendingPath = visitsPath + ".tmp";
            await File.WriteAllTextAsync(pendingPath, visits.ToString(CultureInfo.InvariantCulture), token);
            File.Move(pendingPath, visitsPath, overwrite: true);
        }

        return Results.Ok(new { visits });
    }
    finally
    {
        visitsGate.Release();
    }
}
