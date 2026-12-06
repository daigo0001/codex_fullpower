export const stages = ['更新リクエスト', '認可', 'データベース', '例外ハンドラー', 'レスポンス'];

const traceFor = status => 'b0e' + String(status).padStart(29, '0');
const step = (stage, title, detail) => ({ stage, title, detail });

function scenario({ label, summary, status, statusText, message, steps, logs }) {
  const traceId = traceFor(status);
  return {
    label, summary, status, statusText, traceId, message, steps,
    problem: { type: 'about:blank', title: statusText, status, detail: message, traceId },
    logs: [
      { source: 'Application Insights', level: 'Information', traceId: traceFor(200), event: 'RequestCompleted',
        detail: 'GET /tickets/IT-1031 が 200 を返した別のリクエストです。' },
      ...logs.map(([source, level, event, detail]) => ({ source, level, traceId, event, detail })),
    ],
  };
}

const assignmentCheck = step(1, '現在の担当者を確認', 'ログイン中の社員が、いま対象の案件を更新できるか確認します。');

export const errorScenarios = {
  forbidden: scenario({
    label: '403 · 担当変更で権限を失った',
    summary: '高橋さんが画面を開いた後、管理者が IT-1028 の担当者を変更しました。',
    status: 403,
    statusText: 'Forbidden',
    message: 'この問い合わせを更新する権限がありません。担当を確認してください。',
    steps: [
      step(0, '更新を送信', '高橋さんの画面に残っていた「対応を開始」ボタンから、同じ案件の更新を送ります。'),
      step(1, '更新を拒否', 'セッションは有効です。現在の担当者と操作者が一致せず、更新の認可ポリシーで拒否します。'),
      step(4, '403 を返す', 'アクセス拒否として応答します。更新の SQL は実行せず、業務監査ログに拒否を記録します。'),
    ],
    logs: [
      ['業務監査', 'Information', 'TicketStartDenied', 'actor=employee-ren · ticket=IT-1028 · outcome=Denied · reason=AssignmentChanged'],
      ['Application Insights', 'Information', 'RequestCompleted', 'POST /tickets/IT-1028/start · status=403'],
    ],
  }),
  conflict: scenario({
    label: '409 · 別の更新と競合した',
    summary: '高橋さんの画面に表示された後、管理者が同じ案件の状態を更新しました。',
    status: 409,
    statusText: 'Conflict',
    message: '問い合わせが別の操作で更新されました。画面を再読み込みしてください。',
    steps: [
      step(0, '更新を送信', '画面で開いた時点のバージョンとともに、IT-1028 の更新要求を送ります。'),
      assignmentCheck,
      step(2, '古いバージョンを検出', '認可は通過しました。保存時のバージョンが画面の値と一致せず、更新件数は 0 件です。'),
      step(4, '409 を返す', '更新の競合として応答します。利用者が最新状態を確認できるよう、再読み込みを案内します。'),
    ],
    logs: [
      ['ASP.NET Core', 'Information', 'TicketVersionConflict', 'ticket=IT-1028 · expectedVersion=7 · affectedRows=0'],
      ['Application Insights', 'Information', 'RequestCompleted', 'POST /tickets/IT-1028/start · status=409'],
    ],
  }),
  exception: scenario({
    label: '500 · SQL 接続で例外が起きた',
    summary: '認可は通りましたが、Azure SQL への接続がタイムアウトしました。',
    status: 500,
    statusText: 'Internal Server Error',
    message: '処理を完了できませんでした。時間をおいて再度お試しください。',
    steps: [
      step(0, '更新を送信', '高橋さんが担当する IT-1028 の「対応を開始」を押します。'),
      assignmentCheck,
      step(2, 'DB 接続で例外', '更新用の SQL 接続を開く途中で SqlException が発生しました。この実行では更新コマンドを送信していません。'),
      step(3, '本番用の例外処理', '例外ハンドラーがログへ診断情報を記録し、照会 ID を含む一般的なエラー応答を組み立てます。'),
      step(4, '500 を返す', 'Web 画面には簡潔な案内と照会 ID を表示します。API では同じ照会 ID を Problem Details の traceId で返します。'),
    ],
    logs: [
      ['Application Insights', 'Error', 'DependencyFailed', 'Azure SQL · OpenAsync · 接続タイムアウト'],
      ['ASP.NET Core', 'Error', 'UnexpectedRequestFailure', 'Microsoft.Data.SqlClient.SqlException · 更新コマンド未送信'],
      ['Application Insights', 'Information', 'RequestCompleted', 'POST /tickets/IT-1028/start · status=500'],
    ],
  }),
};

export const sources = {
  http: { label: 'App Service HTTP', summary: 'App Service に到達した要求の時刻、メソッド、パス、ステータスを確認します。' },
  insights: { label: 'Application Insights', summary: 'アプリのリクエスト、例外、依存関係を OperationId でたどります。' },
  entra: { label: 'Microsoft Entra ID', summary: 'サインインログで認証の結果を、監査ログでアプリロールなどの変更を確認します。' },
  audit: { label: '業務監査', summary: 'アプリが記録した操作者 ID、対象、実行した操作、結果を照合します。' },
  azure: { label: 'Azure アクティビティ', summary: 'App Service など Azure リソースの管理操作を確認します。' },
};

function log(id, source, time, event, detail, { actor = '', target = '', result = '' } = {}) {
  return { id, source, time, event, detail, actor, target, result };
}

function detailResponse(time, ticket, actor) {
  return [
    log('http-' + ticket, 'http', time, 'GET /tickets/' + ticket, '詳細画面の応答を記録しました。', { target: ticket, result: '200' }),
    log('audit-' + ticket, 'audit', time, 'TicketDetailReturned', '認可を通過し、このアカウントに問い合わせ詳細を返しました。', { actor, target: ticket, result: '200' }),
  ];
}

const adminActor = 'employee-rin';
const burst = Array.from({ length: 80 }, (_, index) => {
  const elapsed = 5 + index * 5;
  const minutes = String(13 + Math.floor(elapsed / 60)).padStart(2, '0');
  const seconds = String(elapsed % 60).padStart(2, '0');
  return detailResponse('02:' + minutes + ':' + seconds, 'IT-' + (2001 + index), adminActor);
}).flat();

export const incidentLogs = [
  log('entra-assignment', 'entra', '01:35:00', 'アプリロールの割り当て', '別の社員に窓口担当のロールを割り当てた変更です。', { actor: 'ops-identity', target: 'employee-yui', result: '成功' }),
  log('azure-config', 'azure', '01:40:00', 'App Service の構成更新', '運用ジョブからの管理プレーン操作です。', { actor: 'ops-deploy', target: 'inquiry-app', result: '成功' }),
  log('entra-admin', 'entra', '02:11:48', '対話型サインイン', '社内問い合わせ管理アプリへのサインインを記録しました。', { actor: adminActor, target: '社内問い合わせ管理', result: '成功' }),
  log('http-health', 'http', '02:12:10', 'GET /healthz', '定期ヘルスチェックの応答です。', { target: '/healthz', result: '200' }),
  ...burst,
  ...detailResponse('02:14:12', 'IT-1028', 'employee-aoi'),
  log('insights-health', 'insights', '02:17:20', 'RequestCompleted', '定期ヘルスチェックは 18 ms で完了しました。', { target: '/healthz', result: '200' }),
  log('insights-signal', 'insights', '02:20:00', '詳細リクエストの増加', '監視ルールが深夜のアクセス急増を検知しました。調査対象の時間帯は 02:13〜02:20 です。', { target: '/tickets/{id}', result: '調査対象' }),
].sort((a, b) => a.time.localeCompare(b.time));

export const findings = [
  { id: 'signin', text: '02:11:48 に管理者アカウントでサインインが成功した。', confirmed: true,
    explanation: 'Entra のサインインログで時刻、対象アプリ、employee-rin、成功を照合できます。' },
  { id: 'responses', text: 'アプリは同じアカウントに、異なる問い合わせ 80 件の詳細を返した。', confirmed: true,
    explanation: '業務監査を employee-rin と対象時間帯で絞り、TicketDetailReturned の対象 ID を数えます。HTTP ログの同時刻・同じ対象にも 200 が並びます。' },
  { id: 'real-operator', text: 'アカウントの持ち主本人がすべて操作したと確定できる。', confirmed: false,
    explanation: '観測できたのはサインインと、アプリが受け入れたアカウント ID です。本人の操作かを確認するには、当人や端末の証跡との照合が必要です。' },
  { id: 'exfiltration', text: '問い合わせの詳細が第三者へ転送されたと確定できる。', confirmed: false,
    explanation: 'アプリから詳細が返った範囲までは確認できます。応答先の端末からさらに転送されたかは、ここにあるログから判断できません。' },
];
