{{/*
Deployment + Service de um microsserviço Node do Sinaliza.
Parâmetros (dict):
  root     o contexto do Chart ($)
  svc      os valores do serviço (.Values.services.<x>)
  migrate  true: corre as migrações Prisma num initContainer antes do serviço
  command  comando do contentor (opcional; por omissão o CMD da imagem)
  keys     "both" (chave privada e pública do JWT), "public" ou "" (nenhuma)
  secretEnv  YAML com variáveis lidas do Secret (include "sinaliza.fromSecret")
  serviceAccount  ServiceAccount própria (opcional; sem ela o pod não recebe token da API)
  configMap  ConfigMap extra lido como variáveis de ambiente (opcional)
  checksum   soma de controlo extra: o pod é recriado quando muda (opcional)
*/}}
{{- define "sinaliza.app" -}}
{{- $root := .root -}}
{{- $s := .svc -}}
{{- $labels := dict "root" $root "name" $s.name "component" "service" -}}
apiVersion: apps/v1
kind: Deployment
metadata:
  name: {{ $s.name }}
  labels:
    {{- include "sinaliza.labels" $labels | nindent 4 }}
spec:
  {{- if not $s.hpa.enabled }}
  replicas: {{ $s.replicas }}
  {{- end }}
  revisionHistoryLimit: 3
  selector:
    matchLabels:
      {{- include "sinaliza.selector" $s.name | nindent 6 }}
  template:
    metadata:
      labels:
        {{- include "sinaliza.labels" $labels | nindent 8 }}
      annotations:
        {{- include "sinaliza.checksums" $root | nindent 8 }}
        {{- with .checksum }}
        checksum/extra: {{ . }}
        {{- end }}
    spec:
      {{- if .serviceAccount }}
      serviceAccountName: {{ .serviceAccount }}
      automountServiceAccountToken: true
      {{- else }}
      automountServiceAccountToken: false
      {{- end }}
      terminationGracePeriodSeconds: 30
      securityContext:
        runAsNonRoot: true
        runAsUser: {{ $root.Values.podSecurity.runAsUser }}
        runAsGroup: {{ $root.Values.podSecurity.runAsGroup }}
        seccompProfile:
          type: RuntimeDefault
      {{- if .migrate }}
      initContainers:
        - name: migrate
          image: {{ include "sinaliza.image" (dict "root" $root "image" $s.image) }}
          imagePullPolicy: {{ $root.Values.image.pullPolicy }}
          # Aplica as migrações pendentes; o Prisma usa um lock na base de dados, por isso várias
          # réplicas a arrancar ao mesmo tempo não se atropelam.
          command: ["node", "node_modules/prisma/build/index.js", "migrate", "deploy"]
          envFrom:
            - configMapRef:
                name: sinaliza-config
            {{- with .configMap }}
            - configMapRef:
                name: {{ . }}
            {{- end }}
          env:
            {{- .secretEnv | nindent 12 }}
          resources:
            {{- toYaml $s.resources | nindent 12 }}
          securityContext:
            {{- include "sinaliza.containerSecurity" $root | nindent 12 }}
          volumeMounts:
            - name: tmp
              mountPath: /tmp
      {{- end }}
      containers:
        - name: {{ $s.name }}
          image: {{ include "sinaliza.image" (dict "root" $root "image" $s.image) }}
          imagePullPolicy: {{ $root.Values.image.pullPolicy }}
          {{- with .command }}
          command: {{ toJson . }}
          {{- end }}
          ports:
            - name: http
              containerPort: {{ $s.port }}
          envFrom:
            - configMapRef:
                name: sinaliza-config
            {{- with .configMap }}
            - configMapRef:
                name: {{ . }}
            {{- end }}
          env:
            - name: PORT
              value: {{ $s.port | quote }}
            {{- range $key, $value := $s.env }}
            - name: {{ $key }}
              value: {{ $value | quote }}
            {{- end }}
            {{- with .secretEnv }}
            {{- . | nindent 12 }}
            {{- end }}
          # Arranque: até 60 s para o processo responder, antes de as outras sondas contarem.
          startupProbe:
            httpGet: { path: /health/live, port: http }
            periodSeconds: 2
            failureThreshold: 30
          livenessProbe:
            httpGet: { path: /health/live, port: http }
            periodSeconds: 10
            timeoutSeconds: 3
            failureThreshold: 3
          readinessProbe:
            httpGet: { path: /health/ready, port: http }
            periodSeconds: 5
            timeoutSeconds: 3
            failureThreshold: 3
          lifecycle:
            # Dá tempo ao Service para deixar de enviar pedidos antes do SIGTERM (encerramento ordenado).
            preStop:
              exec:
                command: ["sleep", "5"]
          resources:
            {{- toYaml $s.resources | nindent 12 }}
          securityContext:
            {{- include "sinaliza.containerSecurity" $root | nindent 12 }}
          volumeMounts:
            - name: tmp
              mountPath: /tmp
            {{- if .keys }}
            - name: jwt-keys
              mountPath: /run/keys
              readOnly: true
            {{- end }}
      volumes:
        - name: tmp
          emptyDir: {}
        {{- if .keys }}
        - name: jwt-keys
          secret:
            secretName: sinaliza-jwt
            {{- if eq .keys "public" }}
            items:
              - key: jwt-public.pem
                path: jwt-public.pem
            {{- end }}
        {{- end }}
---
apiVersion: v1
kind: Service
metadata:
  name: {{ $s.name }}
  labels:
    {{- include "sinaliza.labels" $labels | nindent 4 }}
spec:
  type: ClusterIP
  selector:
    {{- include "sinaliza.selector" $s.name | nindent 4 }}
  ports:
    - name: http
      port: {{ $s.port }}
      targetPort: http
{{- end }}
