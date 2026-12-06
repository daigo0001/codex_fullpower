export const examples = [
  {
    id: 'dotnet',
    label: 'ASP.NET Core のエラー処理',
    note: 'ASP.NET Core 10 の空の Web プロジェクトに入れられる Program.cs です。ローカルの POST /tickets/IT-1028/start?scenario=storage で DB 接続失敗を TimeoutException で模擬します。権限不足は denied、更新競合は conflict です。運用者は応答の traceId で JSON のログを検索します。Application Insights への送信には計測の設定を追加します。',
    source: String.raw`using System.Diagnostics;
using Microsoft.AspNetCore.Diagnostics;
using Microsoft.AspNetCore.Mvc;

var builder = WebApplication.CreateBuilder(args);
builder.Logging.AddJsonConsole();
builder.Services.AddProblemDetails(options =>
{
    options.CustomizeProblemDetails = context =>
    {
        context.ProblemDetails.Extensions["traceId"] =
            RequestTrace.Id(context.HttpContext);
    };
});
builder.Services.AddExceptionHandler<UnexpectedErrorHandler>();

var app = builder.Build();
app.UseExceptionHandler();

// 教材用の分岐。本番では認可の結果や DB の更新結果を使う。
app.MapPost("/tickets/{id}/start", IResult (string id, string? scenario) =>
    scenario switch
    {
        "denied" => Results.Problem(
            statusCode: 403, title: "この問い合わせを更新できません"),
        "conflict" => Results.Problem(
            statusCode: 409, title: "問い合わせを読み込み直してください"),
        "storage" => throw new TimeoutException("Lab DB connection timed out."),
        null => Results.Ok(new { ticketId = id, status = "対応中" }),
        _ => Results.BadRequest()
    });
app.Run();

sealed class UnexpectedErrorHandler(
    ILogger<UnexpectedErrorHandler> logger,
    IProblemDetailsService problems) : IExceptionHandler
{
    public async ValueTask<bool> TryHandleAsync(
        HttpContext context, Exception exception, CancellationToken cancellationToken)
    {
        var traceId = RequestTrace.Id(context);
        logger.LogError(new EventId(5100, "UnhandledRequest"),
            "Request failed. TraceId={TraceId} ExceptionType={ExceptionType}",
            traceId, exception.GetType().Name);

        context.Response.StatusCode = StatusCodes.Status500InternalServerError;
        var written = await problems.TryWriteAsync(new ProblemDetailsContext
        {
            HttpContext = context,
            ProblemDetails = new ProblemDetails
            {
                Status = StatusCodes.Status500InternalServerError,
                Title = "処理中にエラーが発生しました"
            }
        });

        if (!written)
        {
            // Accept と対応形式が合わないときは照会用 ID をヘッダーに付ける。
            context.Response.Headers["X-Trace-Id"] = traceId;
        }
        return true;
    }
}

static class RequestTrace
{
    public static string Id(HttpContext context) =>
        Activity.Current?.TraceId.ToHexString() ?? context.TraceIdentifier;
}`,
  },
  {
    id: 'audit',
    label: '業務監査ログの記録',
    note: 'Auth Flow Lab の TicketStart ポリシーに監査を加える設計例です。実際のプロジェクトの認可サービス、データストア、監査先につないで使う抜粋です。権限拒否は拒否イベントとして記録し、更新成功のイベントは更新と同じトランザクションで送信待ちにします。監査の保持期間と閲覧権限を決め、収集時のサンプリングから外します。',
    source: String.raw`// 属性認可の後、取得済みの問い合わせと検証済みクレームを使う。
// actorId はサーバーが解決した社内アカウント ID。
var entry = new BusinessAudit(
    EventId: Guid.NewGuid(),
    OccurredAtUtc: DateTimeOffset.UtcNow,
    ActorId: actorId,
    TicketId: ticket.Id,
    Action: "TicketStart",
    Outcome: "Denied",
    TraceId: RequestTrace.Id(HttpContext));

var allowed = await authorization.AuthorizeAsync(User, ticket, "TicketStart");
if (!allowed.Succeeded)
{
    // 拒否は業務データの変更がないため、ここで監査先に記録する。
    await audit.WriteAsync(entry, cancellationToken);
    return Forbid();
}

// 取得時のバージョンを条件に UPDATE する。
// 担当変更などでバージョンが変わっていれば競合としてロールバック。
await using var transaction = await store.BeginTransactionAsync(cancellationToken);
var updated = await store.TryStartAsync(ticket.Id, ticket.Version, cancellationToken);
if (!updated)
{
    await transaction.RollbackAsync(cancellationToken);
    return Conflict();
}

var completed = entry with
{
    Outcome = "Succeeded",
    OccurredAtUtc = DateTimeOffset.UtcNow
};
await store.AddOutboxEntryAsync(completed, cancellationToken);
await transaction.CommitAsync(cancellationToken);
return Ok();

// 別の処理がコミット済みの outbox を読み、監査先へ届ける。
// 再送時は EventId で重複を除く。
// Cookie、Bearer トークン、問い合わせ本文は記録しない。
public sealed record BusinessAudit(
    Guid EventId, DateTimeOffset OccurredAtUtc, string ActorId,
    string TicketId, string Action, string Outcome, string TraceId);`,
  },
  {
    id: 'trace-kql',
    label: 'KQL · 照会 ID で追う',
    note: 'Application Insights を計測済みの Log Analytics ワークスペースで実行します。照会 ID を実際の W3C トレース ID に置き換えます。この .NET 10 例で処理済み例外の診断は ILogger から AppTraces に出ます。AppExceptions は例外テレメトリを収集している場合に確認できます。',
    source: String.raw`let trace = "b0e00000000000000000000000000500";
union withsource=TableName isfuzzy=true
    AppRequests, AppDependencies, AppExceptions, AppTraces
| where TimeGenerated > ago(1h)
| where OperationId == trace
| project TimeGenerated, TableName, OperationId,
    Detail = coalesce(
        tostring(column_ifexists("Name", "")),
        tostring(column_ifexists("OuterType", "")),
        tostring(column_ifexists("Message", ""))),
    ResultCode = tostring(column_ifexists("ResultCode", "")),
    DurationMs = column_ifexists("DurationMs", real(null))
| order by TimeGenerated asc`,
  },
  {
    id: 'investigation-kql',
    label: 'KQL · 閲覧範囲を調べる',
    note: '各クエリを個別に実行し、期間と識別子を調査対象に合わせます。App Service と Entra では対象の診断ログを Log Analytics に送ります。BusinessAudit_CL はアプリが別途収集するカスタムテーブルです。ログ源をまたぐ照合には UTC の時刻、対象アプリ、監査のアカウント ID を使います。App Service の Cookie やクエリ文字列などが収集される構成では、保存前に除外またはマスクする設定も確認します。',
    source: String.raw`// App Service · 詳細を返した HTTP リクエストの件数
AppServiceHTTPLogs
| where TimeGenerated > ago(30m)
| where _ResourceId endswith "/sites/helpdesk-lab"
| where CsMethod == "GET" and ScStatus == 200
| where CsUriStem matches regex @"^/tickets/[^/]+$"
| summarize Requests = count() by bin(TimeGenerated, 5m)
| order by TimeGenerated asc

// Entra ID · 対象アカウントとアプリの対話型サインイン
SigninLogs
| where TimeGenerated > ago(30m)
| where AppId == "<アプリのクライアント ID>"
| where UserId == "<Entra のユーザーオブジェクト ID>"
| project TimeGenerated, UserId, AppId, ResultType, CorrelationId
| order by TimeGenerated asc

// 業務監査 · 同じ社内アカウントへ返した問い合わせを特定
BusinessAudit_CL
| where TimeGenerated > ago(30m)
| where ActorId == "<アプリの社内アカウント ID>"
| where Action == "TicketDetailReturned" and Outcome == "Succeeded"
| summarize Responses = count(), FirstSeen = min(TimeGenerated) by TicketId
| order by FirstSeen asc

// Azure Activity Log · App Service の設定変更履歴
AzureActivity
| where TimeGenerated > ago(30m)
| where _ResourceId endswith "/sites/helpdesk-lab"
    or _ResourceId contains "/sites/helpdesk-lab/"
| where OperationNameValue =~ "Microsoft.Web/sites/config/write"
| project TimeGenerated, Caller, OperationNameValue, ActivityStatusValue, CorrelationId
| order by TimeGenerated asc`,
  },
];

export const references = [
  { label: 'ASP.NET Core のエラー処理', href: 'https://learn.microsoft.com/ja-jp/aspnet/core/fundamentals/error-handling?view=aspnetcore-10.0' },
  { label: '.NET のログと構造化メッセージ', href: 'https://learn.microsoft.com/ja-jp/aspnet/core/fundamentals/logging/?view=aspnetcore-10.0' },
  { label: 'ASP.NET Core の HTTP ログと機微情報', href: 'https://learn.microsoft.com/ja-jp/aspnet/core/fundamentals/http-logging/?view=aspnetcore-10.0' },
  { label: 'App Service の診断ログ', href: 'https://learn.microsoft.com/ja-jp/azure/app-service/troubleshoot-diagnostic-logs' },
  { label: 'App Service のログカテゴリ', href: 'https://learn.microsoft.com/ja-jp/azure/azure-monitor/reference/supported-logs/microsoft-web-sites-logs' },
  { label: 'Application Insights のテレメトリ', href: 'https://learn.microsoft.com/ja-jp/azure/azure-monitor/app/data-model-complete' },
  { label: 'Application Insights の OpenTelemetry 設定', href: 'https://learn.microsoft.com/ja-jp/azure/azure-monitor/app/opentelemetry-enable' },
  { label: 'Application Insights のサンプリング', href: 'https://learn.microsoft.com/ja-jp/azure/azure-monitor/app/opentelemetry-sampling' },
  { label: 'Entra ID サインインログ', href: 'https://learn.microsoft.com/ja-jp/entra/identity/monitoring-health/concept-sign-ins' },
  { label: 'Entra ID 監査ログ', href: 'https://learn.microsoft.com/ja-jp/entra/identity/monitoring-health/concept-audit-logs' },
  { label: 'Azure アクティビティログ', href: 'https://learn.microsoft.com/ja-jp/azure/azure-monitor/fundamentals/activity-log' },
  { label: 'Azure Monitor へのログ送信と診断設定', href: 'https://learn.microsoft.com/ja-jp/azure/azure-monitor/platform/diagnostic-settings' },
];
