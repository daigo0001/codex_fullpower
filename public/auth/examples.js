export const examples = {
  program: {
    label: 'Program.cs · OIDC と Cookie',
    note: 'ASP.NET Core 10 の Web プロジェクトに Microsoft.AspNetCore.Authentication.OpenIdConnect と Microsoft.AspNetCore.Authentication.JwtBearer の 10.0.x パッケージを追加します。Entra:TenantId と Entra:ClientId を設定し、Entra:ClientSecret はシークレットストアなどから渡します。以下の Program.cs に「ミドルウェア」のコードを続けます。単一テナントを想定し、Web アプリの登録に HTTPS の /signin-oidc と3種類のアプリロールを設定します。',
    source: String.raw`using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Authentication.OpenIdConnect;
using Microsoft.IdentityModel.Protocols.OpenIdConnect;

var builder = WebApplication.CreateBuilder(args);
var tenant = builder.Configuration["Entra:TenantId"]
    ?? throw new InvalidOperationException("Entra:TenantId is required.");
var authority = $"https://login.microsoftonline.com/{tenant}/v2.0";

builder.Services.AddControllersWithViews();
builder.Services.AddAuthentication(options =>
{
    options.DefaultScheme = CookieAuthenticationDefaults.AuthenticationScheme;
    options.DefaultChallengeScheme = OpenIdConnectDefaults.AuthenticationScheme;
    options.DefaultForbidScheme = CookieAuthenticationDefaults.AuthenticationScheme;
})
.AddCookie(options =>
{
    options.Cookie.Name = ".AuthFlow.Session";
    options.Cookie.HttpOnly = true;
    options.Cookie.SecurePolicy = CookieSecurePolicy.Always;
    options.Cookie.SameSite = SameSiteMode.Lax;
    options.ExpireTimeSpan = TimeSpan.FromMinutes(30);
    options.SlidingExpiration = false;
    options.Events.OnRedirectToAccessDenied = context =>
    {
        context.Response.StatusCode = StatusCodes.Status403Forbidden;
        return Task.CompletedTask;
    };
})
.AddOpenIdConnect(options =>
{
    options.Authority = authority;
    options.ClientId = builder.Configuration["Entra:ClientId"]
        ?? throw new InvalidOperationException("Entra:ClientId is required.");
    options.ClientSecret = builder.Configuration["Entra:ClientSecret"]
        ?? throw new InvalidOperationException("Entra:ClientSecret is required.");
    options.CallbackPath = "/signin-oidc";
    options.SignInScheme = CookieAuthenticationDefaults.AuthenticationScheme;
    options.ResponseType = OpenIdConnectResponseType.Code;
    options.ResponseMode = OpenIdConnectResponseMode.FormPost;
    options.UsePkce = true;
    // 図と同じように認可リクエストをブラウザー経由で送る。
    options.PushedAuthorizationBehavior = PushedAuthorizationBehavior.Disable;
    options.Scope.Clear();
    options.Scope.Add("openid");
    options.Scope.Add("profile");
    options.MapInboundClaims = false;
    options.TokenValidationParameters.RoleClaimType = "roles";
    options.SaveTokens = false;
})
.AddJwtBearer(options =>
{
    options.Authority = authority;
    options.Audience = builder.Configuration["Entra:ApiClientId"]
        ?? throw new InvalidOperationException("Entra:ApiClientId is required.");
    options.MapInboundClaims = false;
    options.TokenValidationParameters.RoleClaimType = "roles";
});`,
  },
  middleware: {
    label: 'ミドルウェア',
    note: 'Program.cs の続きです。「ポリシー」の TicketPolicies.cs と「詳細・更新」の TicketsController.cs を同じ Web プロジェクトに追加します。Cookie から HttpContext.User を復元してから、見つかったエンドポイントの [Authorize] を評価します。',
    source: String.raw`builder.Services.AddTicketAuthorization();
builder.Services.AddSingleton<TicketStore>();

var app = builder.Build();
app.UseHttpsRedirection();
app.UseRouting();
app.UseAuthentication();  // Cookie を読み、必要に応じて OIDC コールバックを処理
app.UseAuthorization();   // [Authorize] / RequireAuthorization の判定
app.MapControllers();
app.MapGet("/api/admin", () => Results.Ok(new { period = "today", openTickets = 2 }))
    .RequireAuthorization("ApiAdmin");
app.Run();`,
  },
  policies: {
    label: 'ロールと対象データ',
    note: 'TicketPolicies.cs の全文です。AdminOnly はロールだけで判定します。TicketRead と TicketStart は問い合わせを読み込んだ後に呼び出し、tid・oid と保存済みの所有者・担当者を照合します。',
    source: String.raw`using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Authorization;

public static class TicketPolicies
{
    public static IServiceCollection AddTicketAuthorization(
        this IServiceCollection services)
    {
        services.AddAuthorization(options =>
        {
            options.AddPolicy("AdminOnly", policy => policy
                .RequireAuthenticatedUser()
                .RequireRole("Admin"));

            options.AddPolicy("ApiAdmin", policy => policy
                .AddAuthenticationSchemes(JwtBearerDefaults.AuthenticationScheme)
                .RequireAuthenticatedUser()
                .RequireRole("Admin")
                .RequireAssertion(context => context.User.FindAll("scp")
                    .SelectMany(claim => claim.Value.Split(' '))
                    .Contains("Admin.Read", StringComparer.Ordinal)));

            options.AddPolicy("TicketRead", policy => policy
                .RequireAuthenticatedUser()
                .AddRequirements(new TicketAccess(false)));

            options.AddPolicy("TicketStart", policy => policy
                .RequireAuthenticatedUser()
                .AddRequirements(new TicketAccess(true)));
        });
        services.AddSingleton<IAuthorizationHandler, TicketAccessHandler>();
        return services;
    }
}

public sealed record TicketAccess(bool Start) : IAuthorizationRequirement;

public sealed class TicketAccessHandler : AuthorizationHandler<TicketAccess, Ticket>
{
    protected override Task HandleRequirementAsync(
        AuthorizationHandlerContext context, TicketAccess requirement, Ticket ticket)
    {
        var user = context.User;
        var oid = user.FindFirst("oid")?.Value;
        var tid = user.FindFirst("tid")?.Value;
        if (user.Identity?.IsAuthenticated != true || string.IsNullOrEmpty(oid)
            || tid != ticket.TenantId)
        {
            return Task.CompletedTask;
        }

        var admin = user.IsInRole("Admin");
        var agent = user.IsInRole("Agent");
        var owner = user.IsInRole("Applicant") && oid == ticket.OwnerId;
        var allowed = requirement.Start
            ? admin || (agent && oid == ticket.AssigneeId)
            : admin || agent || owner;
        if (allowed)
        {
            context.Succeed(requirement);
        }
        return Task.CompletedTask;
    }
}`,
  },
  detail: {
    label: '問い合わせ詳細・更新',
    note: 'TicketsController.cs の全文です。詳細では対象の有無と閲覧可否を確認してからビューを返します。更新は POST と偽造防止トークンを使い、認可したときのレコードが変わっていない場合だけ確定します。保存先はサンプル用のメモリです。実際の Entra ID とつなぐ場合は、所有者・担当者に対応する社員の実際の oid を保存します。',
    source: String.raw`using System.Collections.Concurrent;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

public sealed record Ticket(
    string Id, string TenantId, string OwnerId, string AssigneeId,
    string Subject, string Status);

public sealed class TicketStore(IConfiguration config)
{
    private readonly ConcurrentDictionary<string, Ticket> tickets = new(
        new[]
        {
            new Ticket("IT-1028", config["Entra:TenantId"]!, "employee-aoi",
                "employee-ren", "VPN に接続できない", "新規"),
            new Ticket("IT-1031", config["Entra:TenantId"]!, "employee-mio",
                "employee-yui", "共有フォルダーの利用申請", "新規")
        }.ToDictionary(ticket => ticket.Id));

    public Ticket? Find(string id) => tickets.GetValueOrDefault(id);

    public bool TryStart(Ticket ticket) =>
        tickets.TryUpdate(ticket.Id, ticket with { Status = "対応中" }, ticket);
}

[Authorize]
public sealed class TicketsController(
    TicketStore tickets, IAuthorizationService authorization) : Controller
{
    [AllowAnonymous]
    [HttpGet("/login")]
    public IActionResult Login() => Challenge(new AuthenticationProperties
    {
        RedirectUri = "/tickets/IT-1028"
    });

    [HttpGet("/tickets/{id}")]
    public async Task<IActionResult> Details(string id)
    {
        var ticket = tickets.Find(id);
        if (ticket is null
            || !(await authorization.AuthorizeAsync(User, ticket, "TicketRead")).Succeeded)
        {
            return NotFound();
        }

        return View(ticket);
    }

    [HttpPost("/tickets/{id}/start")]
    [ValidateAntiForgeryToken]
    public async Task<IActionResult> Start(string id)
    {
        var ticket = tickets.Find(id);
        if (ticket is null
            || !(await authorization.AuthorizeAsync(User, ticket, "TicketRead")).Succeeded)
        {
            return NotFound();
        }
        if (!(await authorization.AuthorizeAsync(User, ticket, "TicketStart")).Succeeded)
        {
            return Forbid();
        }
        if (ticket.Status != "新規" || !tickets.TryStart(ticket))
        {
            return Conflict();
        }

        return RedirectToAction(nameof(Details), new { id = ticket.Id });
    }

    [Authorize(Policy = "AdminOnly")]
    [HttpGet("/admin")]
    public IActionResult Admin() => Content("管理者画面 · 受付状況と監査の概要");
}`,
  },
  view: {
    label: 'Razor のボタン表示',
    note: 'Views/Tickets/Details.cshtml の全文です。同じポリシーに問い合わせを渡してボタンを表示します。POST が届くたびにコントローラーでも再判定します。成功時は詳細へリダイレクトし、最後の画面が 200 になります。',
    source: String.raw`@using Microsoft.AspNetCore.Authorization
@model Ticket
@inject IAuthorizationService Authorization
<!doctype html>
<html lang="ja">
<head>
    <meta charset="utf-8">
    <title>@Model.Id · @Model.Subject</title>
</head>
<body>
    <h1>@Model.Id · @Model.Subject</h1>
    <p>状態: @Model.Status</p>

    @if (Model.Status == "新規"
        && (await Authorization.AuthorizeAsync(User, Model, "TicketStart")).Succeeded)
    {
        <form method="post" action="@Url.Action("Start", "Tickets", new { id = Model.Id })">
            @Html.AntiForgeryToken()
            <button type="submit">対応を開始</button>
        </form>
    }

    @if ((await Authorization.AuthorizeAsync(User, "AdminOnly")).Succeeded)
    {
        <a href="/admin">管理者画面を開く</a>
    }
</body>
</html>`,
  },
  api: {
    label: 'API の 401・403',
    note: '「Program.cs」の AddJwtBearer と「ポリシー」の ApiAdmin を使います。別のアプリ登録に委任スコープ Admin.Read とユーザー向け app role Admin を定義し、v2 アクセストークンを想定します。図の正常・権限不足シナリオでは Admin.Read を取得済みです。Web のログインだけでは、この API 用トークンは取得しません。',
    source: String.raw`// API の app registration のクライアント ID と aud を照合。
options.Audience = builder.Configuration["Entra:ApiClientId"];

// このエンドポイントは ApiAdmin が指定した Bearer スキームで評価。
app.MapGet("/api/admin", () => Results.Ok(new { period = "today", openTickets = 2 }))
    .RequireAuthorization("ApiAdmin");

// 401: 署名・発行者・宛先・有効期限の検証を通ったトークンがない。
// 403: 検証を通ったトークンに Admin ロールか Admin.Read が欠けている。
// 200: 検証とポリシーを通過し、ハンドラーが応答する。`,
  },
  tests: {
    label: '本人・他人・管理者のテスト',
    note: 'xUnit のテストプロジェクトに Web プロジェクトへの参照を追加し、dotnet test で実行します。Entra への接続なしで検証後の ClaimsPrincipal を作り、実際の認可サービスと詳細アクションを確認します。本番の oid には Entra のオブジェクト ID を保存します。',
    source: String.raw`using System;
using System.Collections.Generic;
using System.Security.Claims;
using System.Threading.Tasks;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Xunit;

public sealed class TicketAuthorizationTests
{
    [Theory]
    [InlineData("employee-aoi", "Applicant", "company-lab", true)]  // 本人
    [InlineData("employee-mio", "Applicant", "company-lab", false)] // 他人
    [InlineData("employee-rin", "Admin", "company-lab", true)]      // 管理者
    [InlineData("employee-rin", "Admin", "other-company", false)]   // 別組織
    public async Task DetailsChecksTheSavedTicket(
        string oid, string role, string tid, bool visible)
    {
        using var services = new ServiceCollection()
            .AddLogging().AddTicketAuthorization().BuildServiceProvider();
        var config = new ConfigurationBuilder().AddInMemoryCollection(
            new Dictionary<string, string?> { ["Entra:TenantId"] = "company-lab" }).Build();
        var authorization = services.GetRequiredService<IAuthorizationService>();
        var controller = new TicketsController(new TicketStore(config), authorization)
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext { User = User(oid, role, tid) }
            }
        };

        var result = await controller.Details("IT-1028");
        if (visible)
        {
            var ticket = Assert.IsType<Ticket>(Assert.IsType<ViewResult>(result).Model);
            Assert.Equal("IT-1028", ticket.Id);
        }
        else
        {
            Assert.IsType<NotFoundResult>(result);
        }
    }

    [Theory]
    [InlineData("employee-ren", "Agent", true, false)]  // 担当
    [InlineData("employee-yui", "Agent", false, false)] // 別担当
    [InlineData("employee-aoi", "Applicant", false, false)]
    [InlineData("employee-rin", "Admin", true, true)]
    public async Task UpdateAndAdminUseDifferentPolicies(
        string oid, string role, bool mayUpdate, bool mayAdmin)
    {
        using var services = new ServiceCollection()
            .AddLogging().AddTicketAuthorization().BuildServiceProvider();
        var authorization = services.GetRequiredService<IAuthorizationService>();
        var user = User(oid, role, "company-lab");
        var ticket = new Ticket("IT-1028", "company-lab", "employee-aoi",
            "employee-ren", "VPN に接続できない", "新規");

        Assert.Equal(mayUpdate,
            (await authorization.AuthorizeAsync(user, ticket, "TicketStart")).Succeeded);
        Assert.Equal(mayAdmin,
            (await authorization.AuthorizeAsync(user, "AdminOnly")).Succeeded);
    }

    private static ClaimsPrincipal User(string oid, string role, string tid) =>
        new(new ClaimsIdentity(new[]
        {
            new Claim("oid", oid), new Claim("tid", tid), new Claim("roles", role)
        }, "Test", "name", "roles"));
}`,
  },
};
