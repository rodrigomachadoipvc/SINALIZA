{{/* Etiquetas comuns. Uso: include "sinaliza.labels" (dict "root" $ "name" "x" "component" "service") */}}
{{- define "sinaliza.labels" -}}
app.kubernetes.io/name: {{ .name }}
app.kubernetes.io/part-of: sinaliza
app.kubernetes.io/component: {{ .component }}
app.kubernetes.io/instance: {{ .root.Release.Name }}
app.kubernetes.io/managed-by: {{ .root.Release.Service }}
helm.sh/chart: {{ printf "%s-%s" .root.Chart.Name .root.Chart.Version }}
{{- end }}

{{/* Seletor estável de um componente (não pode mudar entre versões). */}}
{{- define "sinaliza.selector" -}}
app.kubernetes.io/name: {{ . }}
app.kubernetes.io/part-of: sinaliza
{{- end }}

{{/* Imagem de um serviço do Sinaliza no GHCR. */}}
{{- define "sinaliza.image" -}}
{{ .root.Values.image.registry }}/{{ .image }}:{{ .root.Values.image.tag }}
{{- end }}

{{/* Variáveis de ambiente lidas do Secret das credenciais. Uso: lista de pares (VARIAVEL chave). */}}
{{- define "sinaliza.fromSecret" -}}
{{- range . }}
- name: {{ index . 0 }}
  valueFrom:
    secretKeyRef:
      name: sinaliza-credentials
      key: {{ index . 1 }}
{{- end }}
{{- end }}

{{/* Contexto de segurança dos contentores Node: sem root, sem privilégios, só /tmp gravável. */}}
{{- define "sinaliza.containerSecurity" -}}
allowPrivilegeEscalation: false
readOnlyRootFilesystem: {{ .Values.podSecurity.readOnlyRootFilesystem }}
capabilities:
  drop: ["ALL"]
{{- end }}

{{/* Somas de controlo: um pod é recriado quando a configuração ou os segredos mudam. */}}
{{- define "sinaliza.checksums" -}}
checksum/config: {{ include (print .Template.BasePath "/configmap.yaml") . | sha256sum }}
checksum/secrets: {{ include (print .Template.BasePath "/secrets.yaml") . | sha256sum }}
{{- end }}
