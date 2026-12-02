(() => {
  const lab = globalThis.ContainerLab ??= {};
  const cases = {
    normal: { label: "正常", target: "api:8080" },
    loopback: { label: "gateway 内の localhost", target: "localhost:8080", pathNote: "↩ gateway 内" },
    port: { label: "API のポート違い", target: "api:80", pathNote: "× 接続先が違う" },
    pending: { label: "API の起動待ち", target: "api:8080", pathNote: "起動待ち" },
  };
  const commands = {
    services: "docker compose ps -a",
    gateway: "docker compose logs gateway",
    nginxConfig: "docker compose exec gateway nginx -T",
    api: "docker compose logs api",
    readiness: "docker compose exec api curl -fsS http://127.0.0.1:8080/readyz",
  };

  function frame(node, title, description, command, result = "処理中", level = "working") {
    return { node, title, description, command, result, level };
  }

  function requestSteps(caseId, operation) {
    const write = operation === "write";
    const path = write ? "/visits" : "/";
    const curl = `curl${write ? " -X POST" : ""} -i http://127.0.0.1:18081${path}`;
    const start = frame("host", "ホストからリクエストを送る",
      `${write ? "POST" : "GET"} ${path} をホストの 127.0.0.1:18081 に送ります。そこから gateway の TCP ポート 80 へ届く設定です。`, curl);
    if (caseId === "pending") {
      return [start,
        frame("api", "api の準備完了を待つ",
          "api は起動しましたが /readyz が成功していません。初回の起動では、Compose が healthcheck の成功を待ってから gateway を開始します。",
          `${commands.services}\n${commands.readiness}`, "起動待ち"),
        frame("gateway", "ホストから gateway に接続できない",
          "gateway はまだ接続を受け付けていません。Compose の状態と api のログを確認し、readiness が失敗する理由を調べます。",
          `${commands.services}\n${commands.api}`, "接続失敗", "error"),
      ];
    }

    const gateway = frame("gateway", "公開ポートで gateway に届く",
      "Compose の ports がホストの 18081 を gateway の 80 に対応付けています。HTTP を受け取った NGINX が API への転送先を決めます。", commands.services);
    if (caseId === "loopback") {
      return [start, gateway,
        frame("gateway", "localhost が gateway 自身を指す",
          "この設定の localhost は NGINX が動くコンテナ内です。gateway 内の 8080 への接続が拒否され、リクエストはそこで止まります。",
          commands.gateway),
        frame("gateway", "gateway が 502 を返す",
          "NGINX のログで upstream と接続失敗を確認します。Compose の別サービスにはサービス名を使い、転送先を api:8080 に設定します。",
          commands.gateway, "502 Bad Gateway", "error"),
      ];
    }

    const resolve = frame("api", "サービス名 api を解決する",
      "gateway と api は同じ Compose network に参加しています。gateway は Docker の DNS でサービス名 api を解決します。コンテナが作り直されて IP が変わっても、このサンプルは名前から転送先を引き直します。",
      commands.nginxConfig);
    if (caseId === "port") {
      return [start, gateway, resolve,
        frame("api", "名前は解決できても接続できない",
          "転送先は api:80 ですが、ASP.NET Core が待ち受けるポートは 8080 です。api のログで待ち受け先を確かめます。",
          commands.api),
        frame("gateway", "gateway が 502 を返す",
          "このケースでは名前解決は成功しています。api のコンテナ内ポート 8080 を指定して転送し、gateway のログで再確認します。",
          `${commands.gateway}\n${commands.api}`, "502 Bad Gateway", "error"),
      ];
    }

    const app = frame("api", "api:8080 でアプリが応答する",
      write ? "ASP.NET Core が POST /visits を受け付けました。このサンプルは LAB_ENABLE_VISITS で記録機能を有効にしています。"
        : "ASP.NET Core が GET / を受け取り、アプリ名とバージョンを返します。api への通信は Compose network 内で完結します。",
      commands.api);
    const response = frame("host", "gateway 経由でホストに応答が戻る",
      write ? "api が更新後の訪問回数を JSON で返します。ホストから使う URL は gateway の公開ポートのままです。"
        : "ホストで受け取る応答の例は {\"app\":\"container-lab-api\",\"version\":\"1.0\"} です。",
      curl, "200 OK", "success");
    if (write) {
      return [start, gateway, resolve, app,
        { ...frame("volume", "名前付きボリュームに記録する",
          "api が /data に訪問回数を書き込みます。このディレクトリには名前付きボリューム data がマウントされています。", commands.api), record: true },
        response,
      ];
    }
    return [start, gateway, resolve, app, response];
  }

  function newTrace(caseId = "normal", operation = "read", visits = 0) {
    return { caseId, operation, visits, step: 0, recorded: false };
  }

  function move(state, direction) {
    const steps = requestSteps(state.caseId, state.operation);
    const step = Math.max(0, Math.min(steps.length - 1, state.step + direction));
    if (steps[step].record && !state.recorded) {
      return { ...state, step, recorded: true, visits: state.visits + 1 };
    }
    return { ...state, step };
  }

  function recreate(state, removeVolume = false) {
    return newTrace(state.caseId, state.operation, removeVolume ? 0 : state.visits);
  }

  function mountCompose(container) {
    container.innerHTML = `
      <div class="cl-compose">
        <p class="muted">リクエストを最後まで進めたら、接続先や起動状態を切り替え、どこで止まるか確かめましょう。</p>
        <div class="cl-compose-controls">
          <label class="cl-compose-field">接続の条件<select data-co-case></select></label>
          <label class="cl-compose-field">送るリクエスト<select data-co-operation>
            <option value="read">GET /　バージョンを取得</option>
            <option value="write">POST /visits　訪問回数を加算</option>
          </select></label>
        </div>
        <figure class="cl-compose-figure" aria-label="ホストから Compose 内の gateway、api、ボリュームへの経路">
          <div class="cl-compose-host">
            <span class="cl-compose-zone-label">ホスト</span>
            <div class="cl-compose-node" data-co-node="host"><strong>curl / ブラウザ</strong><code>127.0.0.1:18081</code></div>
          </div>
          <span class="cl-compose-arrow" aria-hidden="true"></span>
          <div class="cl-compose-network">
            <span class="cl-compose-zone-label">Compose default network</span>
            <div class="cl-compose-route">
              <div class="cl-compose-node" data-co-node="gateway"><strong>gateway</strong><code>NGINX :80</code></div>
              <div class="cl-compose-target"><code data-co-upstream></code><span class="cl-compose-arrow" aria-hidden="true"></span><span class="cl-compose-route-note" data-co-path-note hidden></span></div>
              <div class="cl-compose-node" data-co-node="api"><strong>api</strong><code>ASP.NET Core :8080</code></div>
            </div>
          </div>
          <div class="cl-compose-volume cl-compose-node" data-co-node="volume"><strong>ボリューム data</strong><code>api の /data</code></div>
          <figcaption class="muted">ブラウザ内のシミュレーションです。表示するコマンドは配布サンプルで試せます。</figcaption>
        </figure>
        <section class="lesson-card cl-compose-step" aria-label="リクエストの進行">
          <div class="cl-compose-step-top">
            <span data-co-progress></span><span class="cl-compose-result" data-co-result></span>
          </div>
          <div aria-live="polite" aria-atomic="true"><h3 data-co-title></h3><p data-co-description></p></div>
          <pre><code data-co-command></code></pre>
          <div class="cl-compose-buttons">
            <button class="button" type="button" data-co-back>前の手順</button>
            <button class="button primary" type="button" data-co-next>次の手順</button>
            <button class="button" type="button" data-co-retry>リクエストをやり直す</button>
          </div>
        </section>
        <section class="lesson-card cl-compose-storage" aria-label="ボリュームの寿命">
          <div class="cl-compose-storage-header"><h3>ボリュームの寿命</h3><span class="cl-compose-counter">訪問回数 <strong data-co-count>0</strong></span></div>
          <p>正常な <code>POST /visits</code> を最後まで進めて、api を作り直した後の値を確かめます。</p>
          <div class="cl-compose-buttons">
            <button class="button" type="button" data-co-preserve>down → up</button>
            <button class="button" type="button" data-co-remove>down -v → up</button>
          </div>
          <p class="cl-compose-volume-note muted" data-co-storage-note aria-live="polite">通常の down では data を保持し、down -v では data も削除します。</p>
        </section>
        <section class="lesson-card cl-compose-config">
          <h3>compose.yaml の読み方</h3>
          <p>サンプルから経路、起動順、保存先に関わる設定を抜き出しました。NGINX の設定や全ファイルは配布サンプルに入っています。</p>
          <pre><code>services:
  api:
    image: container-lab-api:1.0
    environment:
      LAB_ENABLE_VISITS: "true"
    volumes:
      - data:/data
    healthcheck:
      test: ["CMD", "curl", "-fsS", "http://127.0.0.1:8080/readyz"]
  gateway:
    image: nginx:1.28-alpine
    ports:
      - "127.0.0.1:18081:80"
    depends_on:
      api:
        condition: service_healthy
volumes:
  data:</code></pre>
          <p class="callout"><code>depends_on</code> は起動時に api の準備を待つための設定です。稼働中の api が不健康になっても gateway は動き続けるので、それぞれの状態とログを確認します。</p>
          <a class="button" href="#hands-on">手を動かす教材へ</a>
        </section>
        <ul class="cl-compose-references muted" aria-label="Docker の公式資料">
          <li><a href="https://docs.docker.com/compose/how-tos/networking/">ネットワーク</a></li>
          <li><a href="https://docs.docker.com/compose/how-tos/startup-order/">起動順序</a></li>
          <li><a href="https://docs.docker.com/reference/cli/docker/compose/down/">down とボリューム</a></li>
        </ul>
      </div>`;

    const find = selector => container.querySelector(selector);
    const caseSelect = find("[data-co-case]");
    const operationSelect = find("[data-co-operation]");
    for (const [id, scenario] of Object.entries(cases)) {
      const option = container.ownerDocument.createElement("option");
      option.value = id;
      option.textContent = scenario.label;
      caseSelect.append(option);
    }

    const nodes = [...container.querySelectorAll("[data-co-node]")];
    const figure = find(".cl-compose-figure");
    const pathNote = find("[data-co-path-note]");
    const status = find("[data-co-result]");
    const previous = find("[data-co-back]");
    const next = find("[data-co-next]");
    const storageNote = find("[data-co-storage-note]");
    let state = newTrace();

    function render() {
      const steps = requestSteps(state.caseId, state.operation);
      const current = steps[state.step];
      const scenario = cases[state.caseId];
      figure.dataset.case = state.caseId;
      pathNote.textContent = scenario.pathNote ?? "";
      pathNote.hidden = !scenario.pathNote;
      find("[data-co-upstream]").textContent = scenario.target;
      find("[data-co-progress]").textContent = `手順 ${state.step + 1} / ${steps.length}`;
      find("[data-co-title]").textContent = current.title;
      find("[data-co-description]").textContent = current.description;
      find("[data-co-command]").textContent = current.command;
      status.textContent = current.result;
      status.dataset.level = current.level;
      find("[data-co-count]").textContent = String(state.visits);
      previous.disabled = state.step === 0;
      next.disabled = state.step === steps.length - 1;
      for (const node of nodes) {
        if (node.dataset.coNode === current.node) node.setAttribute("aria-current", "step");
        else node.removeAttribute("aria-current");
      }
    }

    function restart() {
      state = newTrace(caseSelect.value, operationSelect.value, state.visits);
      render();
    }

    for (const select of [caseSelect, operationSelect]) select.addEventListener("change", restart);
    for (const [control, direction] of [[previous, -1], [next, 1]]) {
      control.addEventListener("click", () => {
        state = move(state, direction);
        render();
      });
    }
    find("[data-co-retry]").addEventListener("click", restart);
    for (const [selector, removeVolume] of [["[data-co-preserve]", false], ["[data-co-remove]", true]]) {
      find(selector).addEventListener("click", () => {
        state = recreate(state, removeVolume);
        storageNote.textContent = removeVolume ? "data を破棄して起動し直しました。訪問回数は 0 に戻りました。"
          : `コンテナを作り直して同じ data をマウントしました。訪問回数は ${state.visits} のままです。`;
        render();
      });
    }
    render();
  }

  lab.mountCompose = mountCompose;
  lab.composeModel = { requestSteps, newTrace, move, recreate };
})();
