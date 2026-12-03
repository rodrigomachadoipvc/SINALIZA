// Kubernetes resource quantities (only the forms used for CPU and memory).

const MEMORY_UNITS: Record<string, number> = {
  '': 1,
  k: 1e3,
  M: 1e6,
  G: 1e9,
  T: 1e12,
  Ki: 1024,
  Mi: 1024 ** 2,
  Gi: 1024 ** 3,
  Ti: 1024 ** 4,
};

/** `500m`, `0.5`, `1` → millicores; null when the text is not a CPU quantity. */
export function parseCpu(quantity: string): number | null {
  const match = /^(\d+(?:\.\d+)?)(m?)$/.exec(quantity.trim());
  if (!match) return null;
  const value = Number(match[1]);
  const millis = match[2] === 'm' ? value : value * 1000;
  return Number.isFinite(millis) && millis > 0 ? Math.round(millis) : null;
}

/** `256Mi`, `1Gi`, `512M`, `1073741824` → bytes; null when the text is not a memory quantity. */
export function parseMemory(quantity: string): number | null {
  const match = /^(\d+(?:\.\d+)?)(Ki|Mi|Gi|Ti|k|M|G|T)?$/.exec(quantity.trim());
  if (!match) return null;
  const bytes = Number(match[1]) * (MEMORY_UNITS[match[2] ?? ''] ?? Number.NaN);
  return Number.isFinite(bytes) && bytes > 0 ? Math.round(bytes) : null;
}

export function formatCpu(millis: number): string {
  return millis % 1000 === 0 ? String(millis / 1000) : `${millis}m`;
}

export function formatMemory(bytes: number): string {
  for (const unit of ['Ti', 'Gi', 'Mi', 'Ki'] as const) {
    const size = MEMORY_UNITS[unit] as number;
    if (bytes % size === 0) return `${bytes / size}${unit}`;
  }
  return String(bytes);
}
