# Container Lab 実習

ASP.NET Core の小さな API を Docker、Compose、Kubernetes で順に動かします。どの環境でも `GET /` がアプリ名とイメージに含めたバージョンを返すので、配信されている版を確認できます。

Docker Engine または Docker Desktop と Compose v2 を用意します。Kubernetes の実習には [kind](https://kind.sigs.k8s.io/docs/user/quick-start/) と [kubectl](https://kubernetes.io/docs/tasks/tools/) も必要です。コマンドはこのフォルダに移動した Bash で実行します。初回はベースイメージや kind のノードイメージを取得できるネットワークが必要です。

## 1. Docker でビルドして起動

```bash
docker build -t container-lab-api:1.0 .
docker run -d --name container-lab-api \
  -p 127.0.0.1:18080:8080 \
  -e LAB_ENABLE_VISITS=true \
  container-lab-api:1.0

curl --retry 10 --retry-all-errors --retry-delay 1 -fsS http://127.0.0.1:18080/readyz
curl -fsS http://127.0.0.1:18080/
curl -fsS -d '' http://127.0.0.1:18080/visits
docker logs container-lab-api
```

`GET /` の応答は `{"app":"container-lab-api","version":"1.0"}` です。`127.0.0.1:18080:8080` はホスト側の `18080` をコンテナの `8080` へ公開します。接続を確認するときは `docker ps -a` で状態、`docker port container-lab-api` で公開ポート、`docker logs container-lab-api` でアプリが待ち受けているポートを照合します。

`Dockerfile` の SDK ステージは `dotnet publish` まで行い、実行ステージは発行物を ASP.NET Core ランタイムにコピーします。`docker image inspect container-lab-api:1.0 --format '{{.Id}}'` でローカルのイメージ ID を確認できます。レジストリに置いたイメージを固定する場合は `registry.example/app@sha256:...` のようにマニフェストダイジェストを指定します。

## 2. 名前付きボリュームでデータを残す

最初のコンテナでは訪問数がコンテナの `/data/visits.txt` に保存されています。コンテナを削除し、今度はボリュームを `/data` にマウントして起動します。

```bash
docker stop container-lab-api
docker rm container-lab-api
docker volume create container-lab-data
docker run -d --name container-lab-api \
  -p 127.0.0.1:18080:8080 \
  -e LAB_ENABLE_VISITS=true \
  -v container-lab-data:/data \
  container-lab-api:1.0

curl --retry 10 --retry-all-errors --retry-delay 1 -fsS http://127.0.0.1:18080/readyz
curl -fsS -d '' http://127.0.0.1:18080/visits
docker stop container-lab-api
docker rm container-lab-api
docker run -d --name container-lab-api \
  -p 127.0.0.1:18080:8080 \
  -e LAB_ENABLE_VISITS=true \
  -v container-lab-data:/data \
  container-lab-api:1.0
curl --retry 10 --retry-all-errors --retry-delay 1 -fsS http://127.0.0.1:18080/readyz
curl -fsS http://127.0.0.1:18080/visits
```

同じボリュームを使った2個目のコンテナからも訪問数を読めます。実習後は `docker stop container-lab-api`、`docker rm container-lab-api` の順に停止・削除できます。訪問数のデータも消す場合は `docker volume rm container-lab-data` を実行します。

## 3. Compose で NGINX と API を接続

```bash
docker compose up -d --build --wait
docker compose ps
curl --retry 10 --retry-all-errors --retry-delay 1 -fsS http://127.0.0.1:18081/
curl -fsS -d '' http://127.0.0.1:18081/visits
docker compose exec api curl -fsS http://127.0.0.1:8080/readyz
docker compose logs gateway api
```

リクエストは `127.0.0.1:18081 → gateway:80 → api:8080` の順に届きます。Compose のデフォルトネットワークでは、NGINX からサービス名 `api` を使って API に接続できます。API の `8080` の公開範囲は Compose ネットワークです。ホストからは gateway の `18081` にアクセスします。

`curl -d ''` は空のデータを持つ POST です。NGINX は API に HTTP/1.1 で転送します。

`depends_on` の `service_healthy` は、Compose が起動するときに API のヘルスチェックを待ちます。起動後に API が落ちた場合は gateway のログと `docker compose ps` で確認できます。NGINX は Docker の内部 DNS を使ってバックエンドのアドレスを引き直します。

`docker compose down` はこの Compose のコンテナとネットワークを終了します。再度 `up` すると、名前付きボリューム `data` の訪問数を引き続き読めます。ボリュームも消して初期状態に戻す場合は `docker compose down --volumes` を実行します。

## 4. kind で Kubernetes の Deployment と Service を試す

クラスター名は `container-lab`、namespace も `container-lab` を使います。新しいシェルを開いてから、実習用の kubeconfig を指定します。

```bash
export KUBECONFIG="$PWD/.container-lab-kubeconfig"
kind create cluster --name container-lab
kind load docker-image --name container-lab container-lab-api:1.0
kubectl --context kind-container-lab create namespace container-lab
kubectl --context kind-container-lab -n container-lab apply -f k8s.yaml
kubectl --context kind-container-lab -n container-lab rollout status deployment/container-lab-api --timeout=90s
kubectl --context kind-container-lab -n container-lab get deploy,pods,svc
```

ローカルで API を見る間は `port-forward` を別のターミナルで実行します。同じフォルダで実行用の kubeconfig を指定してください。

```bash
KUBECONFIG="$PWD/.container-lab-kubeconfig" kubectl --context kind-container-lab \
  -n container-lab port-forward svc/container-lab-api 18082:80
```

`curl -fsS http://127.0.0.1:18082/` で版を確認できます。Deployment は Pod を2個に保ち、Service はラベルが揃う Pod のうち通常は Ready の Pod を接続先にします。`port-forward` は Service が選べる Pod の1個に接続するため、その Pod の入れ替えで終了した場合は再実行します。Kubernetes の実習では `/` とヘルスチェックを使い、訪問数を記録する機能は無効です。

### ローリングアップデートと復旧

```bash
docker build --build-arg APP_VERSION=1.1 -t container-lab-api:1.1 .
kind load docker-image --name container-lab container-lab-api:1.1
kubectl --context kind-container-lab -n container-lab set image deployment/container-lab-api api=container-lab-api:1.1
kubectl --context kind-container-lab -n container-lab rollout status deployment/container-lab-api --timeout=90s
kubectl --context kind-container-lab -n container-lab get rs,pods
```

次にあえて `/readyz` を 503 にする新しいリビジョンを出します。`/healthz` は成功し続けるので、Pod が動作していても接続を受け付ける準備が整わない状態を見られます。

```bash
kubectl --context kind-container-lab -n container-lab set env deployment/container-lab-api LAB_READY=false
kubectl --context kind-container-lab -n container-lab rollout status deployment/container-lab-api --timeout=20s
kubectl --context kind-container-lab -n container-lab get pods,endpointslice
kubectl --context kind-container-lab -n container-lab describe pods -l app=container-lab-api

kubectl --context kind-container-lab -n container-lab rollout undo deployment/container-lab-api
kubectl --context kind-container-lab -n container-lab rollout status deployment/container-lab-api --timeout=90s
```

readiness が失敗した Pod が増える間、元の Ready な Pod は残ります。更新の待機は20秒でタイムアウトする例です。`undo` で直前の正常な Pod テンプレートへ戻します。実習が終わったら `port-forward` を Ctrl+C で止め、`kind delete cluster --name container-lab` でこの実習用クラスターを削除します。

## 公式資料

- [Docker のマルチステージビルド](https://docs.docker.com/build/building/multi-stage/) · [Docker のポート公開](https://docs.docker.com/engine/network/port-publishing/) · [ボリューム](https://docs.docker.com/engine/storage/volumes/)
- [Compose のネットワーク](https://docs.docker.com/compose/how-tos/networking/) · [Compose の起動順序](https://docs.docker.com/compose/how-tos/startup-order/)
- [Kubernetes Deployment](https://kubernetes.io/docs/concepts/workloads/controllers/deployment/) · [Service](https://kubernetes.io/docs/concepts/services-networking/service/) · [Probe](https://kubernetes.io/docs/concepts/configuration/liveness-readiness-startup-probes/) · [kind のイメージ読み込み](https://kind.sigs.k8s.io/docs/user/quick-start/#loading-an-image-into-your-cluster)
