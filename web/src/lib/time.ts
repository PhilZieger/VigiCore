export const DAY_MS = 86_400_000;

// Date locale au format AAAA-MM-JJ, utilisée par les champs de sélection du jour
export const toDateInput = (d: Date) => {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

// Minuit local du jour donné au format AAAA-MM-JJ
export const dayStartOf = (day: string) => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d).getTime();
};

export const formatHour = (t: number) =>
  new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
