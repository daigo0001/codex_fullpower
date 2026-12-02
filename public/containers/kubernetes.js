(() => {
  const lab = globalThis.ContainerLab ??= {};
  const app = "container-lab-api";
  const kubectl = "kubectl --context kind-container-lab -n container-lab";
  const podStates = {
    ready: { label: "Ready", status: "Running", detail: "Service の転送対象です。" },
    pending: { label: "Pending", status: "Pending", detail: "Pod が作成され、スケジューラーがノードを割り当てます。" },
    starting: { label: "Running · 未 Ready", status: "Running", detail: "コンテナは起動しました。Readiness probe の合格を待ちます。" },
    unready: { label: "Running · 未 Ready", status: "Running", detail: "アプリは稼働中です。Readiness probe が HTTP 503 を受けています。" },
    pulling: { label: "ImagePullBackOff", status: "ImagePullBackOff", detail: "ノードがイメージを取得できず、間隔を空けて再試行しています。" },
  };

  const pod = (name, version, state = "ready") => ({ name, version, state });
  const oldA = pod("旧版 A", "1.0");
  const oldB = pod("旧版 B", "1.0");
  const newC = pod("新版 C", "1.1");
  const newD = pod("新版 D", "1.1");
  const stable = { title: "旧版 1.0 が稼働中", detail: "Deployment が指定した 2 個の Pod が Ready。Service の名前はこの後も同じです。", pods: [oldA, oldB] };

  function schedule(version) {
    return {
      title: "新しい ReplicaSet を作る",
      detail: "Deployment の Pod テンプレートが更新され、ReplicaSet が新版 Pod を 1 個作ります。maxSurge: 1 のため、一時的に 3 個まで増やせます。",
      pods: [oldA, oldB, pod("新版 C", version, "pending")],
    };
  }

  const scenarios = {
    rollout: {
      label: "正常な更新",
      description: "1.0 から 1.1 へ更新します。Service を通る通信を試しながら進めてください。",
      version: "1.1",
      steps: [stable, schedule("1.1"), {
        title: "ノードでコンテナが起動",
        detail: "割り当て先の kubelet がイメージを用意して起動します。プロセスが Running になった後、/readyz の合格を待ちます。",
        pods: [oldA, oldB, pod("新版 C", "1.1", "starting")],
      }, {
        title: "新旧どちらにも転送できる",
        detail: "新版 C が Ready になりました。Service のセレクターは両方の版に一致するので、この時点では 1.0 と 1.1 の両方が転送対象です。",
        pods: [oldA, oldB, newC],
      }, {
        title: "旧版を 1 個減らし、新版を追加",
        detail: "旧版 A の終了後、新版 D が起動します。意図した更新で利用可能なレプリカを減らさないように、先に動き始めた新版 C と旧版 B を維持します。",
        pods: [oldB, newC, pod("新版 D", "1.1", "starting")],
      }, {
        title: "新版 1.1 への更新完了",
        detail: "新版 D が Ready になり、残っていた旧版 B の終了も完了しました。Service の名前とポートは変わらず、転送対象が新版 2 個に入れ替わります。",
        pods: [newC, newD],
      }],
    },
    readiness: {
      label: "Readiness エラー",
      description: "新版に LAB_READY=false を設定すると、/readyz が HTTP 503 を返します。起動と通信受付の状態を見比べましょう。",
      version: "1.1",
      steps: [stable, schedule("1.1"), {
        title: "Running でも転送対象に入らない",
        detail: "新版の /healthz は 200、/readyz は 503。Readiness の失敗でコンテナは再起動せず、旧版 2 個が通信を受け続けます。",
        pods: [oldA, oldB, pod("新版 C", "1.1", "unready")],
        event: "Warning  Unhealthy  Readiness probe failed: HTTP probe failed with statuscode: 503",
        recoverable: true,
      }, {
        title: "進捗期限を超える",
        detail: "新版が利用可能になるのを待つ間に progressDeadlineSeconds を超え、Deployment に ProgressDeadlineExceeded が記録されます。前版への復旧は運用者が判断します。",
        pods: [oldA, oldB, pod("新版 C", "1.1", "unready")],
        event: "Deployment: Progressing=False, reason=ProgressDeadlineExceeded",
        recoverable: true,
      }],
    },
    image: {
      label: "イメージを取得できない",
      description: "存在しないタグ missing を指定します。起動する前に起きる失敗を観察します。",
      version: "missing",
      steps: [stable, schedule("missing"), {
        title: "ImagePullBackOff を観測",
        detail: "ノードへの割り当て後、イメージの取得で失敗しました。コンテナの起動前なので、まず Pod の Events でイメージ名とタグを確認します。",
        pods: [oldA, oldB, pod("新版 C", "missing", "pulling")],
        event: `Warning  Failed  Failed to pull image "${app}:missing"`,
        recoverable: true,
      }, {
        title: "イメージの取得先を確認する",
        detail: "ローカルの Docker にあるイメージを kind で使う場合、ノードに kind load docker-image で読み込みます。この例は存在しないタグなので、前の配備へ戻すか、検証済みタグを指定して更新します。",
        pods: [oldA, oldB, pod("新版 C", "missing", "pulling")],
        event: "Warning  BackOff  Back-off pulling image",
        recoverable: true,
      }],
    },
  };

  function timeline(scenario, undoAt = null) {
    const steps = scenarios[scenario]?.steps;
    if (!steps || (undoAt !== null && !steps[undoAt]?.recoverable)) {
      throw new RangeError("Unknown rollout or rollback step");
    }
    if (undoAt === null) return steps;
    return [...steps.slice(0, undoAt + 1), {
      title: "ロールバックでテンプレートを戻す",
      detail: "kubectl rollout undo で直前の Pod テンプレートに戻します。この場面では旧版 ReplicaSet に Ready の Pod が 2 個残っています。",
      pods: steps[undoAt].pods,
      rollingBack: true,
    }, {
      title: "旧版 1.0 を維持して復旧",
      detail: "失敗した新版 Pod が終了し、旧版 2 個が残ります。Service を通る通信と rollout status の結果を確かめます。",
      pods: [oldA, oldB],
      rollingBack: true,
    }];
  }

  function snapshot(scenario, index, undoAt = null) {
    const step = timeline(scenario, undoAt)[index];
    if (!step) throw new RangeError("Unknown rollout step");
    const targets = step.pods.filter((item) => item.state === "ready");
    const version = index === 0 || step.rollingBack ? "1.0" : scenarios[scenario].version;
    return { ...step, version, targets, desired: 2 };
  }

  function request(state, count) {
    if (state.targets.length === 0) return null;
    return state.targets[count % state.targets.length];
  }

  lab.kubernetesModel = { scenarios, timeline, snapshot, request };

  const manifest = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: container-lab-api
spec:
  replicas: 2
  revisionHistoryLimit: 3
  selector:
    matchLabels:
      app: container-lab-api
  strategy:
    type: RollingUpdate
    rollingUpdate:
      maxUnavailable: 0
      maxSurge: 1
  template:
    metadata:
      labels:
        app: container-lab-api
    spec:
      containers:
        - name: api
          image: container-lab-api:1.0
          imagePullPolicy: IfNotPresent
          ports:
            - name: http
              containerPort: 8080
          readinessProbe:
            httpGet:
              path: /readyz
              port: http
          livenessProbe:
            httpGet:
              path: /healthz
              port: http
---
apiVersion: v1
kind: Service
metadata:
  name: container-lab-api
spec:
  type: ClusterIP
  selector:
    app: container-lab-api
  ports:
    - port: 80
      targetPort: http`;

  const diagnostics = [
    ["配備と Pod を観測", `${kubectl} get deployment ${app}\n${kubectl} get rs,pods -l app=${app} -o wide`, "READY と STATUS を比べ、旧版・新版がどのノードにいるか確かめます。"],
    ["失敗の根拠を確認", `${kubectl} describe pod <Pod名>\n${kubectl} logs <Pod名>`, "describe の Events から probe の失敗や image pull エラーを調べます。ログはコンテナが起動した場合に確認します。"],
    ["Service の転送先を確認", `${kubectl} get endpointslice \\\n  -l kubernetes.io/service-name=${app} -o yaml`, "EndpointSlice の conditions.ready と addresses を見比べます。"],
    ["更新と復旧を観測", `${kubectl} rollout status deployment/${app}\n${kubectl} rollout history deployment/${app}\n${kubectl} rollout undo deployment/${app}`, "状態と履歴を確認し、前の配備へ戻すと判断したときに undo を実行します。"],
  ];

  function mountKubernetes(container) {
    const document = container.ownerDocument;
    const el = (tag, className, value) => {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (value !== undefined) node.textContent = value;
      return node;
    };
    const button = (label, onClick, className = "button") => {
      const node = el("button", className, label);
      node.type = "button";
      node.addEventListener("click", onClick);
      return node;
    };

    let scenario = "rollout";
    let index = 0;
    let undoAt = null;
    let packet = 0;
    const root = el("div", "k-lab");
    const first = el("section", "lesson-card k-intro");
    const controls = el("div", "k-cases");
    controls.setAttribute("role", "group");
    controls.setAttribute("aria-label", "Kubernetes のシナリオ");
    const description = el("p", "muted");
    const selectors = Object.entries(scenarios).map(([id, value]) => [id, button(value.label, () => {
      scenario = id;
      reset();
    })]);
    controls.append(...selectors.map(([, node]) => node));
    first.append(el("h3", "", "Deployment の更新を観測する"), el("p", "muted", "ブラウザー内でコントローラーの動きを再現した演習です。"), controls, description);

    const view = el("section", "lesson-card k-view");
    const header = el("div", "k-stage");
    const progress = el("span", "k-progress");
    const title = el("h3", "");
    const context = el("p", "muted");
    header.setAttribute("role", "status");
    header.append(progress, title, context);
    const actions = el("div", "k-actions");
    const previous = button("前の状態", () => move(-1));
    const next = button("次の状態", () => move(1), "button primary");
    const restart = button("最初から", reset);
    const undo = button("前の配備に戻す", () => {
      undoAt = index;
      move(1);
      next.focus({ preventScroll: true });
    });
    actions.append(previous, next, undo, restart);

    const graph = el("div", "k-scene");
    const controller = el("div", "k-object");
    const template = el("code", "");
    controller.append(el("span", "k-caption", "Deployment"), el("strong", "", app), template);
    const relation = el("p", "k-relation", "↓ ReplicaSet が Pod を維持");
    const replicaSets = el("div", "k-replicas");
    graph.append(controller, relation, replicaSets);

    const routing = el("div", "k-routing");
    const service = el("div", "k-object k-service");
    const targetNames = el("p", "k-targets");
    service.append(el("span", "k-caption", "Service · ClusterIP"), el("strong", "", `${app}:80`), el("code", "", "app=container-lab-api → :8080"), targetNames);
    const send = button("Service にリクエスト", () => {
      const state = snapshot(scenario, index, undoAt);
      const target = request(state, packet++);
      result.textContent = target ? `HTTP 200 · ${target.name} (${target.version}) が応答` : "Ready の Pod を待っています。";
      for (const item of replicaSets.querySelectorAll("[data-pod]")) {
        item.classList.toggle("k-packet", item.dataset.pod === target?.name);
      }
    }, "button primary");
    const result = el("p", "k-result muted");
    result.setAttribute("role", "status");
    routing.append(service, send, result);
    const observed = el("pre", "k-output");
    const workbench = el("div", "k-workbench");
    workbench.append(graph, routing);
    view.append(header, actions, workbench, observed);

    const guide = el("section", "lesson-card k-guide");
    guide.append(el("h3", "", "クラスタで観測するコマンド"));
    for (const [heading, command, note] of diagnostics) {
      const details = el("details", "");
      details.append(el("summary", "", heading), el("pre", "k-code", command), el("p", "muted", note));
      guide.append(details);
    }
    const spec = el("details", "");
    spec.append(el("summary", "", "Deployment と Service の YAML"), el("pre", "k-code", manifest), el("p", "muted", "このマニフェストの主要部分を表示しています。実行にはハンズオンの k8s.yaml を使います。"));
    guide.append(spec);
    const local = el("p", "callout k-local");
    const handsOn = el("a", "", "実機ハンズオン");
    handsOn.href = "#hands-on";
    local.append("手元の kind では ", el("code", "", `${kubectl} port-forward svc/${app} 18082:80`), " で確認できます。port-forward セッションは選ばれた 1 Pod につながります。演習では Service を通る通信を表すため、Ready の Pod を順番に選びます。", handsOn);
    const sources = el("p", "k-sources");
    const reference = (label, url) => {
      const node = el("a", "", label);
      node.href = url;
      return node;
    };
    sources.append(reference("Deployment", "https://kubernetes.io/docs/concepts/workloads/controllers/deployment/"), reference("Service", "https://kubernetes.io/docs/concepts/services-networking/service/"), reference("Probes", "https://kubernetes.io/docs/concepts/configuration/liveness-readiness-startup-probes/"));
    guide.append(local, sources);
    root.append(first, view, guide);
    container.append(root);

    function reset() {
      index = 0;
      undoAt = null;
      render();
    }

    function move(direction) {
      index += direction;
      render();
    }

    function render() {
      const steps = timeline(scenario, undoAt);
      const state = snapshot(scenario, index, undoAt);
      for (const [id, node] of selectors) node.setAttribute("aria-pressed", String(id === scenario));
      description.textContent = scenarios[scenario].description;
      progress.textContent = `${index + 1} / ${steps.length}`;
      title.textContent = state.title;
      context.textContent = state.detail;
      previous.disabled = index === 0;
      next.disabled = index === steps.length - 1;
      undo.hidden = !state.recoverable || undoAt !== null;
      template.textContent = `replicas: ${state.desired} · ${app}:${state.version}`;
      targetNames.textContent = `転送対象 ${state.targets.length} 個 · ${state.targets.map((item) => item.name).join("、")}`;
      result.textContent = "クラスタ内のクライアントから Service の 80 番へ送ります。";
      packet = 0;

      const versions = [...new Set(state.pods.map((item) => item.version))];
      replicaSets.replaceChildren(...versions.map((version) => {
        const group = el("div", "k-rs");
        const members = state.pods.filter((item) => item.version === version);
        const heading = el("p", "k-rs-label", `ReplicaSet ${version} · Pod ${members.length} 個`);
        const cards = members.map((item) => {
          const { label, detail } = podStates[item.state];
          const card = el("div", "k-pod");
          card.dataset.pod = item.name;
          card.dataset.state = item.state;
          card.append(el("span", "k-caption", "Pod"), el("strong", "", item.name), el("span", "k-pod-state", label), el("p", "muted", detail));
          return card;
        });
        group.append(heading, ...cards);
        return group;
      }));

      const rows = state.pods.map((item) => `${item.name}  ${item.state === "ready" ? "1/1" : "0/1"}  ${podStates[item.state].status}`);
      observed.textContent = ["観測例  Pod / READY / STATUS", ...rows, state.event].filter(Boolean).join("\n");
    }

    render();
  }

  lab.mountKubernetes = mountKubernetes;
})();
