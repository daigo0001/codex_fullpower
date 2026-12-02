(() => {
  const lab = globalThis.ContainerLab ??= {};
  const imageTag = "container-lab-api:1.0";
  const containerName = "lab-api";
  const volumeName = "container-lab-data";
  const host = "http://127.0.0.1:18080";

  const changes = {
    initial: { label: "初回ビルド", invalidFrom: 0, summary: "キャッシュが空の状態から、依存の復元と publish を順に実行します。" },
    same: { label: "変更なし", invalidFrom: 5, summary: "同じベースイメージ、設定、入力ファイルなら、前回のレイヤーを再利用できます。" },
    source: { label: "Program.cs を変更", invalidFrom: 2, summary: "プロジェクト設定の COPY と restore を再利用し、ソースの COPY 以降を作り直します。" },
    project: { label: "csproj を変更", invalidFrom: 0, summary: "復元の入力が変わり、プロジェクト設定の COPY から publish とランタイムへの COPY までやり直します。" },
  };
  const buildLayers = [
    ["COPY LabApi.csproj NuGet.Config", "復元に必要な入力を先に入れる"],
    ["RUN dotnet restore", "プロジェクトの依存関係を復元する"],
    ["COPY Program.cs", "今回のアプリのソースを入れる"],
    ["RUN dotnet publish", "実行に使うファイルを /publish に出す"],
    ["COPY --from=build /publish/", "publish の出力をランタイム側へコピーする"],
  ];

  function buildPlan(change) {
    if (!Object.hasOwn(changes, change)) throw new RangeError("Unknown Docker build case");
    return buildLayers.map(([instruction, reason], index) => ({ instruction, reason, cached: index < changes[change].invalidFrom }));
  }

  const ports = {
    correct: { label: "18080 → 8080", binding: "127.0.0.1:18080:8080" },
    wrong: { label: "18080 → 80", binding: "127.0.0.1:18080:80" },
    private: { label: "公開しない", binding: "" },
  };

  function runCommand({ port, mount }) {
    const binding = ports[port].binding;
    return [
      `docker run -d --name ${containerName}`,
      binding && `-p ${binding}`,
      "-e LAB_ENABLE_VISITS=true",
      mount && `-v ${volumeName}:/data`,
      imageTag,
    ].filter(Boolean).join(" \\\n  ");
  }

  function initialRuntime() {
    return { container: null, nextId: 1, volumeVisits: null };
  }

  function visits(state) {
    const { container } = state;
    if (!container) return null;
    return container.mount ? state.volumeVisits : container.localVisits;
  }

  const actions = {
    run: { text: "docker run" },
    stop: { text: "docker stop", command: `docker stop ${containerName}` },
    start: { text: "docker start", command: `docker start ${containerName}` },
    remove: { text: "docker rm", command: `docker rm ${containerName}` },
    ps: { text: "docker ps -a", command: "docker ps -a" },
    logs: { text: "docker logs", command: `docker logs ${containerName}` },
    root: { text: "GET /", command: `curl -i ${host}/` },
    health: { text: "GET /healthz", command: `curl -i ${host}/healthz`, path: "/healthz" },
    ready: { text: "GET /readyz", command: `curl -i ${host}/readyz`, path: "/readyz" },
    read: { text: "GET /visits", command: `curl -i ${host}/visits` },
    write: { text: "POST /visits", command: `curl -i -X POST ${host}/visits` },
  };

  function simulate(state, action, options = { port: "correct", mount: false }) {
    if (!Object.hasOwn(actions, action)) throw new RangeError("Unknown Docker action");
    const current = state.container;
    const command = action === "run" ? runCommand(options) : actions[action].command;
    const reply = (output, note, next = state, outcome = "ok") => ({ state: next, command, output, note, outcome });
    const error = (output, note) => reply(output, note, state, "blocked");
    const missing = () => error(`Error: No such container: ${containerName}`, "docker run でイメージからコンテナを作成して起動します。");

    switch (action) {
      case "run": {
        if (current) return error(`Error: container name "/${containerName}" is already in use`, "この名前のコンテナが残っています。公開ポートやマウントを変えるには、停止して削除してから作り直します。");
        const { port, mount } = options;
        const container = { id: state.nextId, running: true, port, mount, localVisits: 0 };
        return reply(`lab-api · #${container.id}`, `${imageTag} からコンテナ #${container.id} を作り、アプリを起動しました。`, {
          container, nextId: state.nextId + 1, volumeVisits: mount ? state.volumeVisits ?? 0 : state.volumeVisits,
        });
      }
      case "stop":
        if (!current) return missing();
        return reply(containerName, "アプリを停止しました。コンテナの設定と書き込んだファイルは残っています。", { ...state, container: { ...current, running: false } });
      case "start":
        if (!current) return missing();
        return reply(containerName, "同じコンテナを起動しました。公開ポート、マウント、書き込んだファイルは作成時のコンテナに引き継がれます。", { ...state, container: { ...current, running: true } });
      case "remove":
        if (!current) return missing();
        if (current.running) return error("Error: container is running", "先に docker stop で停止すると削除できます。");
        return reply(containerName, current.mount ? "コンテナを削除しました。名前付きボリュームは残っています。" : "コンテナとその書き込みレイヤーを削除しました。次に作るコンテナは新しい /data から始まります。", { ...state, container: null });
      case "ps": {
        const listing = current ? `\n${containerName}   ${current.running ? "Up" : "Exited"}   ${current.running && ports[current.port].binding ? `127.0.0.1:18080->${current.port === "wrong" ? 80 : 8080}/tcp` : ""}` : "";
        return reply(`NAMES     STATUS   PORTS${listing}`, "停止中のコンテナも表示します。稼働状態と、ホストに公開しているポートを確認できます。");
      }
      case "logs":
        if (!current) return missing();
        return reply("Now listening on: http://[::]:8080\nApplication started." + (current.running ? "" : "\nApplication is shutting down..."), "コンテナ側のログにはアプリが待ち受けたポートが出ます。docker ps の転送先と見比べます。");
      default:
        if (!current?.running) return error("curl: 127.0.0.1:18080 に接続できません", "まず docker ps -a で起動状態を確認します。");
        if (current.port === "private") return error("curl: 127.0.0.1:18080 に接続できません", "アプリはコンテナ内の 8080 で待ち受け中です。ホストから試すにはポートを公開したコンテナを作ります。");
        if (current.port === "wrong") return error("curl: ホストポート経由の接続に失敗", "転送先は 80 で、アプリの待ち受けは 8080 です。docker ps -a と docker logs で確認できます。");

        if (action === "root") return reply('HTTP/1.1 200 OK\n\n{"app":"container-lab-api","version":"1.0"}', "ホストの 18080 からコンテナの 8080 に届きました。");
        if (action === "health" || action === "ready") return reply(`HTTP/1.1 200 OK\n\n{"status":"${action === "health" ? "alive" : "ready"}"}`, `${actions[action].path} の応答を確認しました。`);
        if (action === "read") return reply(`HTTP/1.1 200 OK\n\n{"visits":${visits(state)}}`, current.mount ? `ボリューム ${volumeName} の記録を読み取りました。` : "コンテナの書き込みレイヤーから記録を読み取りました。");

        const count = visits(state) + 1;
        const next = current.mount ? { ...state, volumeVisits: count } : { ...state, container: { ...current, localVisits: count } };
        return reply(`HTTP/1.1 200 OK\n\n{"visits":${count}}`, current.mount ? "名前付きボリュームの /data に保存しました。" : "このコンテナの書き込みレイヤーの /data に保存しました。", next);
    }
  }

  function element(document, tag, classes, value) {
    const node = document.createElement(tag);
    if (classes) node.className = classes;
    if (value != null) node.textContent = value;
    return node;
  }

  function button(document, label, className = "button secondary") {
    const node = element(document, "button", className, label);
    node.type = "button";
    return node;
  }

  function link(document, label, href) {
    const node = element(document, "a", "", label);
    node.href = href;
    return node;
  }

  function codeblock(document, label, text) {
    const wrapper = element(document, "div", "docker-code");
    const header = element(document, "div", "docker-code-header");
    const copy = button(document, "コピー");
    copy.setAttribute("aria-label", `${label} をコピー`);
    const pre = element(document, "pre", "", text);
    pre.tabIndex = 0;
    pre.setAttribute("aria-label", label);
    const status = element(document, "span", "docker-copy-status");
    status.setAttribute("role", "status");
    copy.addEventListener("click", async () => {
      try {
        await document.defaultView.navigator.clipboard.writeText(pre.textContent);
        status.textContent = "コピーしました";
      } catch {
        const selection = document.getSelection();
        if (selection) {
          const range = document.createRange();
          range.selectNodeContents(pre);
          selection.removeAllRanges();
          selection.addRange(range);
          pre.focus();
        }
        status.textContent = "テキストを選択しました";
      }
    });
    header.append(element(document, "span", "", label), status, copy);
    wrapper.append(header, pre);
    return { wrapper, pre, status };
  }

  function renderBuild(document) {
    const section = element(document, "section", "docker-section");
    section.append(element(document, "h3", "", "Dockerfile からイメージへ"));
    const pipeline = element(document, "ol", "docker-build-pipeline");
    for (const [name, description] of [
      ["ビルドコンテキスト", "docker build の末尾の . が対象です。.dockerignore で bin、obj、.git などを除外します。"],
      ["SDK ステージ", "ソースと .NET SDK で restore と publish を行い、実行ファイルを出力します。"],
      ["ランタイムステージ", "ASP.NET Core ランタイムに publish の出力を載せて、起動するイメージにします。"],
    ]) {
      const stage = element(document, "li", "lesson-card");
      stage.append(element(document, "strong", "", name), element(document, "p", "", description));
      pipeline.append(stage);
    }
    const build = codeblock(document, "ビルドコマンド", `docker build -t ${imageTag} .`);
    const dockerfile = lab.sampleFiles.find(file => file.path === "Dockerfile").content;
    const preview = codeblock(document, "Dockerfile", dockerfile);
    const controls = element(document, "div", "docker-buttons");
    controls.setAttribute("role", "group");
    controls.setAttribute("aria-label", "ビルド時の変更");
    const feedback = element(document, "p", "docker-build-note muted");
    feedback.setAttribute("role", "status");
    const list = element(document, "ol", "docker-layer-list");
    const cases = new Map();
    function show(change) {
      for (const [id, control] of cases) control.setAttribute("aria-pressed", String(id === change));
      feedback.textContent = changes[change].summary;
      list.replaceChildren(...buildPlan(change).map(layer => {
        const row = element(document, "li", "");
        const badge = element(document, "span", layer.cached ? "docker-badge is-cached" : "docker-badge", layer.cached ? "再利用" : "実行");
        const description = element(document, "div", "");
        description.append(element(document, "code", "docker-layer-code", layer.instruction), element(document, "p", "muted", layer.reason));
        row.append(badge, description);
        return row;
      }));
    }
    for (const [id, change] of Object.entries(changes)) {
      const control = button(document, change.label);
      control.addEventListener("click", () => show(id));
      controls.append(control);
      cases.set(id, control);
    }
    show("initial");
    const cache = element(document, "div", "docker-cache lesson-card");
    cache.append(element(document, "h4", "", "変更すると、どこから作り直す？"), controls, feedback, list);
    const columns = element(document, "div", "docker-two docker-build-columns");
    columns.append(preview.wrapper, cache);
    section.append(pipeline, build.wrapper, columns);
    return section;
  }

  function renderRuntime(document) {
    const section = element(document, "section", "docker-section docker-runtime");
    section.append(element(document, "h3", "", "コンテナを起動して調べる"));
    section.append(element(document, "p", "muted", "下のボタンでコマンドを模擬実行できます。公開ポートと保存先を変えて、応答や記録の動きを比べます。"));
    const choose = element(document, "div", "docker-demo-options");
    const portLabel = element(document, "label", "docker-field", "次に作るコンテナのポート");
    const portSelect = element(document, "select", "");
    for (const [value, port] of Object.entries(ports)) {
      const option = element(document, "option", "", port.label);
      option.value = value;
      portSelect.append(option);
    }
    portLabel.append(portSelect);
    const mountLabel = element(document, "label", "docker-check");
    const mount = element(document, "input", "");
    mount.type = "checkbox";
    mountLabel.append(mount, "名前付きボリュームを /data にマウント");
    choose.append(portLabel, mountLabel);

    const snapshot = element(document, "dl", "docker-snapshot");
    const nextCommand = codeblock(document, "次の起動コマンド", "");
    const output = codeblock(document, "実行内容と結果（模擬）", "まだコマンドを実行していません。");
    const evidence = element(document, "p", "docker-runtime-note callout");
    evidence.setAttribute("role", "status");
    const runButtons = element(document, "div", "docker-buttons docker-run-buttons");
    const inspectButtons = element(document, "div", "docker-buttons");
    const requestButtons = element(document, "div", "docker-buttons");
    const scenarios = element(document, "div", "docker-buttons docker-scenarios");
    scenarios.setAttribute("role", "group");
    scenarios.setAttribute("aria-label", "Docker 演習の初期状態");
    const operations = element(document, "div", "docker-operation-list");
    let state = initialRuntime();

    function settings() {
      return { port: portSelect.value, mount: mount.checked };
    }

    function showNextCommand() {
      nextCommand.pre.textContent = runCommand(settings());
      nextCommand.status.textContent = "";
    }

    function showState(result) {
      const current = state.container;
      const stats = [
        ["コンテナ", current ? `#${current.id} ${current.running ? "起動中" : "停止中"}` : "なし"],
        ["現在のポート", current ? ports[current.port].label : "—"],
        ["コンテナの /data", current ? `${current.mount ? "ボリューム" : "書き込みレイヤー"} · ${visits(state)} 件` : "—"],
        ["名前付きボリューム", state.volumeVisits == null ? "なし" : `${state.volumeVisits} 件保存`],
      ];
      snapshot.replaceChildren(...stats.map(([name, value]) => {
        const item = element(document, "div", "");
        item.append(element(document, "dt", "muted", name), element(document, "dd", "", value));
        return item;
      }));
      if (result) {
        output.pre.textContent = `$ ${result.command}\n\n${result.output}`;
        output.status.textContent = "";
        evidence.textContent = result.note;
        evidence.dataset.outcome = result.outcome;
      }
    }

    for (const [label, group, ids] of [
      ["ライフサイクル", runButtons, ["run", "stop", "start", "remove"]],
      ["調査", inspectButtons, ["ps", "logs"]],
      ["ホストからリクエスト", requestButtons, ["root", "health", "ready", "read", "write"]],
    ]) {
      const title = element(document, "p", "docker-operation-title", label);
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", label);
      for (const id of ids) {
        const control = button(document, actions[id].text, id === "run" ? "button primary" : undefined);
        control.addEventListener("click", () => {
          const result = simulate(state, id, settings());
          state = result.state;
          showState(result);
        });
        group.append(control);
      }
      operations.append(title, group);
    }

    for (const [label, port, useVolume, note] of [
      ["ポート違いを再現", "wrong", false, "まず GET / を試し、docker ps -a と docker logs で転送先と待ち受けを調べます。停止・削除したあと、正しいポートで作り直してください。"],
      ["ボリュームを試す", "correct", true, "POST /visits で記録し、停止・削除してから同じボリュームで起動し直します。GET /visits で記録を確かめられます。"],
      ["初期状態に戻す", null, false, "docker run で起動し、GET / で版を確認します。"],
    ]) {
      const control = button(document, label);
      control.addEventListener("click", () => {
        portSelect.value = port ?? "correct";
        mount.checked = useVolume;
        const start = initialRuntime();
        const result = port ? simulate(start, "run", settings()) : null;
        state = result?.state ?? start;
        showNextCommand();
        showState(result ?? undefined);
        if (!result) {
          output.pre.textContent = "まだコマンドを実行していません。";
          output.status.textContent = "";
        }
        evidence.dataset.outcome = "ok";
        evidence.textContent = note;
      });
      scenarios.append(control);
    }

    portSelect.addEventListener("change", showNextCommand);
    mount.addEventListener("change", showNextCommand);
    showNextCommand();
    showState();
    evidence.textContent = "docker run で起動し、GET / で版を確認します。";
    const plan = element(document, "div", "lesson-card docker-runtime-plan");
    plan.append(choose, nextCommand.wrapper, operations);
    const result = element(document, "div", "docker-runtime-result");
    result.append(snapshot, output.wrapper, evidence);
    const columns = element(document, "div", "docker-two docker-runtime-columns");
    columns.append(plan, result);
    const foot = element(document, "p", "muted", "EXPOSE はコンテナのポートを説明するメタデータです。-p の左側がホストのポート、右側がコンテナのポートです。127.0.0.1 に割り当てたポートは同じマシンから確認できます。");
    section.append(scenarios, columns, foot);
    return section;
  }

  function mountDocker(container) {
    if (container.querySelector(".docker-lab")) return;
    const document = container.ownerDocument;
    const content = element(document, "div", "docker-lab");
    const history = element(document, "section", "docker-section");
    history.append(element(document, "h3", "", "イメージ・タグ・ダイジェスト・コンテナ"));
    const terms = element(document, "dl", "docker-terms");
    for (const [term, description] of [
      ["イメージ", "アプリと実行環境をまとめた起動元。1つのイメージから複数のコンテナを作れます。"],
      ["タグ", "container-lab-api:1.0 のような名前。同じタグを別のイメージへ付け替えられます。"],
      ["ダイジェスト", "レジストリが扱うイメージの内容識別子。ACR などから同じ版を取得するときは @sha256:… で指定できます。"],
      ["コンテナ", "イメージから作る実行単位。起動時に公開ポートやボリュームを指定できます。"],
    ]) {
      const item = element(document, "div", "lesson-card");
      item.append(element(document, "dt", "", term), element(document, "dd", "muted", description));
      terms.append(item);
    }
    history.append(terms);
    const footer = element(document, "footer", "docker-links");
    footer.append(link(document, "実際のファイルと手順", "#hands-on"),
      link(document, "マルチステージビルド", "https://docs.docker.com/build/building/multi-stage/"),
      link(document, "キャッシュ", "https://docs.docker.com/build/cache/invalidation/"),
      link(document, "ポート公開", "https://docs.docker.com/engine/network/port-publishing/"),
      link(document, "ボリューム", "https://docs.docker.com/engine/storage/volumes/"));
    content.append(renderBuild(document), renderRuntime(document), history, footer);
    container.append(content);
  }

  lab.mountDocker = mountDocker;
  lab.dockerModel = { buildPlan, initialRuntime, runCommand, simulate, visits };
})();
