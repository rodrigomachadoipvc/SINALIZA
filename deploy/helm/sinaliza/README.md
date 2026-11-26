# Helm Chart do Sinaliza

Instala o Sinaliza completo num cluster Kubernetes (testado no Minikube): os cinco
microsserviços, o backoffice, PostgreSQL/PostGIS, RabbitMQ, RustFS (S3) e o Mailpit.

| Componente | Objetos |
| --- | --- |
| api-gateway, identity, occurrence | Deployment, Service, HorizontalPodAutoscaler |
| municipal, notification | Deployment, Service |
| backoffice | Deployment, Service |
| PostgreSQL, RabbitMQ, RustFS | StatefulSet, Service, PersistentVolumeClaim |
| Configuração | ConfigMap `sinaliza-config`, Secrets `sinaliza-credentials` e `sinaliza-jwt` |
| Entrada | Ingress (`/api`, `/docs`, `/occurrence-photos`, `/`) |
| Rede | NetworkPolicies: entrada bloqueada por omissão, só o necessário aberto |

As migrações das bases de dados correm num _initContainer_ antes de cada serviço arrancar, e um
Job (_hook_ do Helm) cria o bucket das fotografias.

## Instalar no Minikube

```powershell
minikube start --driver=docker --cpus=4 --memory=6g --cni=calico   # Calico aplica as NetworkPolicies
minikube addons enable ingress
minikube addons enable metrics-server

# Depois de ligar o Minikube, esperar pelo controlador do Ingress (senão o install falha
# com "failed calling webhook validate.nginx.ingress.kubernetes.io").
kubectl wait -n ingress-nginx --for=condition=ready pod -l app.kubernetes.io/component=controller --timeout=180s

helm install sinaliza deploy/helm/sinaliza -n sinaliza --create-namespace `
  --set-file jwt.privateKey=infra/keys/jwt-private.pem `
  --set-file jwt.publicKey=infra/keys/jwt-public.pem

kubectl get pods -n sinaliza -w      # esperar que fiquem todos Running 1/1
helm test sinaliza -n sinaliza       # o gateway vê os quatro serviços
```

As chaves do JWT geram-se com `sh scripts/gerar-chaves.sh` (não vão para o git).

Para abrir no navegador, deixar a correr noutro terminal:

```powershell
kubectl port-forward -n ingress-nginx service/ingress-nginx-controller 8080:80
```

e usar <http://localhost:8080> (backoffice), <http://localhost:8080/api> e
<http://localhost:8080/docs>. Para outro endereço, mudar `publicUrl` no `values.yaml`.

## Dados de demonstração

```powershell
kubectl exec -n sinaliza deploy/identity-service -- node dist/seed.js
kubectl exec -n sinaliza deploy/occurrence-service -- env SEED_API_URL=http://ingress-nginx-controller.ingress-nginx.svc.cluster.local/api node dist/seed.js
```

## Atualizar, voltar atrás e remover

```powershell
helm upgrade sinaliza deploy/helm/sinaliza -n sinaliza --reuse-values --set image.tag=sha-<commit>
helm history sinaliza -n sinaliza
helm rollback sinaliza <revisão> -n sinaliza
helm uninstall sinaliza -n sinaliza   # os PVC ficam; apagar com kubectl delete pvc --all -n sinaliza
```

## Valores principais (`values.yaml`)

| Valor | Para quê |
| --- | --- |
| `publicUrl` | endereço que o navegador usa (links de email, fotografias, CORS) |
| `image.registry`, `image.tag` | imagens no GHCR; a tag é sempre fixa (`sha-<commit>` ou versão) |
| `services.<serviço>.replicas`, `.resources`, `.hpa`, `.env` | réplicas, CPU e memória, escalamento e variáveis de cada serviço |
| `credentials.*` | palavras-passe e chaves (Secret); mudar fora do ambiente local |
| `postgres`, `rabbitmq`, `storage` `.storage` | tamanho dos volumes |
| `podSecurity` | utilizador e sistema de ficheiros só de leitura dos serviços |
