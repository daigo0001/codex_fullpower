export const people = {
  applicant: { name: '佐藤 葵', label: '申請者', role: 'Applicant', oid: 'employee-aoi', tid: 'company-lab' },
  agent: { name: '高橋 蓮', label: '窓口担当', role: 'Agent', oid: 'employee-ren', tid: 'company-lab' },
  admin: { name: '伊藤 凛', label: '管理者', role: 'Admin', oid: 'employee-rin', tid: 'company-lab' },
};

export const initialTickets = [
  { id: 'IT-1028', subject: 'VPN に接続できない', owner: 'employee-aoi', assignee: 'employee-ren', tid: 'company-lab', status: '新規' },
  { id: 'IT-1031', subject: '共有フォルダーの利用申請', owner: 'employee-mio', assignee: 'employee-yui', tid: 'company-lab', status: '新規' },
];

export const operations = {
  read: { label: '詳細を開く', request: ticket => `GET /tickets/${ticket.id}` },
  update: { label: '対応を開始', request: ticket => `POST /tickets/${ticket.id}/start` },
  admin: { label: '管理者画面を開く', request: () => 'GET /admin' },
};

function decision(status, check, reason, body = '') {
  return { status, check, reason, body };
}

export function authorize(person, ticket, operation) {
  if (operation === 'admin') {
    return person.role === 'Admin'
      ? decision(200, 'AdminOnly ポリシー', 'roles に Admin があるため許可しました。', '管理者画面 · 受付状況と監査の概要')
      : decision(403, 'AdminOnly ポリシー', 'roles に Admin がありません。問い合わせの所有者や担当者は、この判定に使いません。');
  }

  const staff = person.role === 'Agent' || person.role === 'Admin';
  const owner = person.role === 'Applicant' && ticket?.owner === person.oid;
  const canRead = ticket?.tid === person.tid && (owner || staff);
  if (!canRead) {
    return decision(404, 'TicketRead ポリシー', '対象がない場合と閲覧範囲外の場合は同じ応答を返します。申請者は本人の案件に限って閲覧できます。');
  }

  if (operation === 'read') {
    return decision(200, 'TicketRead ポリシー', owner
      ? '同じ組織で、oid が問い合わせの所有者と一致しました。'
      : '窓口担当・管理者は同じ組織の問い合わせを閲覧できます。', ticket.subject);
  }

  const canUpdate = person.role === 'Admin' || (person.role === 'Agent' && ticket.assignee === person.oid);
  if (!canUpdate) {
    return decision(403, 'TicketStart ポリシー', 'この操作は同じ組織の管理者と、対象に割り当てられた窓口担当に許可します。');
  }

  if (ticket.status !== '新規') {
    return decision(409, '状態遷移の確認', '対応開始は「新規」から実行できます。状態は変更されません。');
  }

  return decision(200, 'TicketStart ポリシー', person.role === 'Admin'
    ? '同じ組織の管理者として更新を許可しました。'
    : '窓口担当のロールがあり、oid が割り当て先と一致しました。', '新規 → 対応中');
}

export const outcomes = {
  200: 'OK', 302: 'Found', 401: 'Unauthorized',
  403: 'Forbidden', 404: 'Not Found', 409: 'Conflict',
};

const step = (from, to, label, detail, wire, code) => ({ from, to, label, detail, wire, code });

export const loginSteps = [
  step(0, 1, '未ログインで詳細へ', 'ブラウザーが詳細を要求します。MVC の Cookie 認証で HttpContext.User を確立できず、[Authorize] がチャレンジを起こします。',
    'GET /tickets/IT-1028\nCookie: なし', 'middleware'),
  step(1, 0, 'ログインへ誘導', 'OIDC ハンドラーが Entra ID の認可エンドポイントを指す 302 を返します。「ログイン」ボタンから始めた場合も Challenge() から同じフローに入ります。',
    '302 Found\nLocation: https://entra.example/oauth2/v2.0/authorize?…', 'program'),
  step(0, 2, '認可エンドポイントへ', 'ブラウザーがリダイレクトをたどります。OAuth 2.0 の認可コードフローに、サインインのための OpenID Connect（OIDC）を組み合わせます。',
    'GET /authorize\nresponse_type=code · scope=openid profile\nstate=… · nonce=… · code_challenge=…', 'program'),
  step(2, 2, 'Entra ID で認証', 'Entra ID が社員の本人確認を行います。必要に応じて多要素認証が行われます。既存の Entra セッションが有効なら、再入力を省ける場合があります。',
    '認証結果（架空）: 社員 佐藤 葵', 'program'),
  step(2, 0, '認可コードを返す', 'この例では form_post を使います。Entra ID が MVC のコールバックへ送るフォームをブラウザーに返します。コードは短時間・一回限りの交換用です。',
    '200 OK\n<form action="https://mvc.example/signin-oidc" method="post">\n  code=lab-code · state=…', 'program'),
  step(0, 1, 'MVC のコールバック', 'ブラウザーがコードを転送します。OIDC ハンドラーがサインインを始めた要求との相関を確認します。',
    'POST /signin-oidc\ncode=lab-code · state=…', 'program'),
  step(1, 2, 'サーバー側でコードを交換', 'MVC が Entra ID のトークンエンドポイントに、コード、同じ redirect_uri、PKCE の code_verifier とクライアント認証を送ります。',
    'POST /token（サーバー間）\ngrant_type=authorization_code · code=lab-code\nredirect_uri=… · code_verifier=… · クライアント認証', 'program'),
  step(2, 1, 'トークンを MVC に返す', 'ID トークンは MVC がログインしたユーザーを確認するために使います。業務 API を呼ぶ構成では、対象 API のスコープを要求して、その API 宛てのアクセストークンを取得します。',
    '200 OK（サーバー間）\nid_token: aud=mvc-client-id\n別途 API を要求した例: access_token の aud=ticket-api-client-id', 'program'),
  step(1, 1, 'ID トークンを検証', 'OIDC ハンドラーが発行者・宛先・有効期限や nonce を確認します。Entra の署名付きトークンの検証には公開鍵を使い、検証済みのクレームからアプリ内のユーザーを作ります。この例では tid と oid で社員を、roles でアプリロールを表します。',
    'ID token（概念表示）\niss=… · aud=mvc-client-id · exp=… · nonce=…\ntid=company-lab · oid=employee-aoi · roles=[Applicant]', 'program'),
  step(1, 0, 'セッション Cookie を発行', 'Cookie ハンドラーが認証チケットを保護して Cookie に入れます。ブラウザーは MVC の Cookie を保存し、元の詳細画面へ戻ります。',
    '302 Found\nSet-Cookie: .AuthFlow.Session=lab-ticket; Secure; HttpOnly; SameSite=Lax\nLocation: /tickets/IT-1028', 'program'),
  step(0, 1, 'Cookie 付きで再アクセス', '認証ミドルウェアが Cookie からユーザーを復元します。[Authorize] を通過した後、コントローラーが問い合わせを読み込み、本人かどうかを認可します。',
    'GET /tickets/IT-1028\nCookie: .AuthFlow.Session=lab-ticket', 'detail'),
  step(1, 0, '本人の詳細を表示', '所有者とユーザーの oid が同じ組織内で一致し、詳細を返します。別の問い合わせを開くときも、その対象に対して判定します。',
    '200 OK\nIT-1028 · VPN に接続できない', 'detail'),
];

export const incidents = {
  anonymous: { label: 'Web · 未ログイン', api: false, credential: 'Cookie: なし',
    detail: 'Cookie が送られていないため、ユーザーを確立できません。', status: 302 },
  expired: { label: 'Web · セッション期限切れ', api: false, credential: 'Cookie: .AuthFlow.Session=expired-lab-ticket',
    detail: '期限切れの認証チケットが届いた例です。ブラウザーが失効した Cookie を送らなければ、未ログイン時と同じ扱いになります。', status: 302 },
  'web-denied': { label: 'Web · 管理者権限なし', api: false, credential: 'Cookie: .AuthFlow.Session=lab-ticket',
    detail: 'Cookie は有効です。roles が Agent の窓口担当を復元し、AdminOnly ポリシーに進みます。', status: 403 },
  'api-missing': { label: 'API · トークンなし', api: true, credential: 'Authorization: なし',
    detail: 'Bearer トークンが届かず、API は呼び出し元を認証できません。MVC の Cookie でログインしていても、Bearer 専用 API では別の認証が必要です。', status: 401 },
  audience: { label: 'API · トークンの宛先違い', api: true, credential: 'Authorization: Bearer lab-other-api-token',
    detail: 'aud が other-api-client-id です。API が期待する ticket-api-client-id と一致せず、トークンを拒否します。', status: 401 },
  'api-denied': { label: 'API · 管理者権限なし', api: true, credential: 'Authorization: Bearer lab-agent-token',
    detail: '署名、iss、aud、有効期限の検証を通過しました。アクセストークンから得た scp は Admin.Read、roles は Agent です。', status: 403 },
  'api-ok': { label: 'API · 管理者として成功', api: true, credential: 'Authorization: Bearer lab-admin-token',
    detail: '署名、iss、aud、有効期限の検証を通過しました。アクセストークンから得た scp は Admin.Read、roles は Admin です。', status: 200 },
};

export function incidentSteps(scenario) {
  const { api, credential, detail, status } = scenario;
  const handler = api ? 'JWT Bearer ハンドラー' : 'Cookie ハンドラー';
  const server = api ? '問い合わせ API' : 'MVC アプリ';
  const target = api ? '管理者用 API' : '管理者画面';
  const path = api ? '/api/admin' : '/admin';
  const steps = [
    step(0, 1, `${target}へ要求`, `${server} に管理者向けの要求を送ります。`,
      `GET ${path}\n${credential}`, api ? 'api' : 'middleware'),
    step(1, 1, '認証を確認', detail, handler, api ? 'api' : 'middleware'),
  ];
  if (status !== 401 && status !== 302) {
    steps.push(step(1, 1, '管理者ポリシーを評価', status === 200
      ? '必要な権限を確認できたので、管理者用のアクションへ進みます。'
      : '認証は通りましたが、AdminOnly が要求する Admin ロールがありません。',
    status === 200 ? 'roles=[Admin] → 許可' : 'roles=[Agent] → 拒否', api ? 'api' : 'policies'));
  }

  const result = {
    302: ['認証で停止 · チャレンジ', '管理者ポリシーのロール判定へ進む前に、OIDC のログイン先を返します。',
      '302 Found\nLocation: https://entra.example/oauth2/v2.0/authorize?…'],
    401: ['認証で停止 · チャレンジ', 'Bearer 認証が成立せず、API は認証を要求する応答を返します。',
      `401 Unauthorized\nWWW-Authenticate: Bearer${scenario === incidents.audience ? ' error="invalid_token"' : ''}`],
    403: ['認可で停止 · 権限不足', api ? '有効なトークンでも必要な権限がなければ拒否します。' : 'この例では Cookie のアクセス拒否時に直接 403 を返すよう設定しています。',
      '403 Forbidden'],
    200: ['アクションが応答', '認証と管理者ポリシーを通過し、管理情報を返します。', '200 OK\n{"period":"today","openTickets":2}'],
  }[status];
  steps.push(step(1, 0, ...result, api ? 'api' : 'program'));
  if (status === 302) {
    steps.push(step(0, 2, 'リダイレクトをたどる', 'ブラウザーは Location に従い、Entra ID にサインインを要求します。元の要求はここで中断しており、ログイン後に再試行されます。',
      'GET /oauth2/v2.0/authorize?…', 'program'));
  }
  return steps;
}
