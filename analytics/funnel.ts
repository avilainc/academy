// Avaliação de funil por janela de tempo, aplicada à sequência ordenada de
// eventos de um grupo (sessão ou perfil).
//
// Regras:
// - as etapas precisam ocorrer em ordem e com horário estritamente crescente;
// - a etapa N só avança se ocorrer até `windowMs` depois do início da cadeia;
// - um mesmo evento nunca preenche duas etapas consecutivas;
// - entre cadeias que alcançam a mesma etapa, prevalece a de início mais recente,
//   que deixa mais tempo para as etapas seguintes.

export interface FunnelStep { event: string; where: Array<{ key: string; value: string }> }
export interface FunnelEvent { name: string; path: string | null; properties: Record<string, unknown>; t: number }

export function stepMatches(step: FunnelStep, event: FunnelEvent) {
  if (step.event !== event.name) return false;
  return step.where.every(({ key, value }) => {
    const actual = key === 'path' ? event.path : event.properties[key];
    if (actual === undefined || actual === null) return false;
    return String(actual) === value;
  });
}

export function evaluate(steps: FunnelStep[], events: FunnelEvent[], windowMs: number) {
  const chains: Array<number[] | null> = steps.map(() => null);
  for (const event of events) {
    for (let i = steps.length - 1; i >= 0; i--) {
      if (!stepMatches(steps[i], event)) continue;
      if (i === 0) { chains[0] = [event.t]; continue; }
      const previous = chains[i - 1];
      if (!previous) continue;
      if (event.t <= previous[previous.length - 1] || event.t - previous[0] > windowMs) continue;
      const current = chains[i];
      if (!current || previous[0] >= current[0]) chains[i] = [...previous, event.t];
    }
  }
  for (let i = steps.length - 1; i >= 0; i--) if (chains[i]) return { level: i + 1, times: chains[i]! };
  return { level: 0, times: [] as number[] };
}

export function median(values: number[]) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}
