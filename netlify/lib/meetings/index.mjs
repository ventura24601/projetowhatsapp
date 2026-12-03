// Ponto de entrada do módulo de reuniões (usado pela sincronização diária e pelo comando local).
// O acompanhamento é feito na página Reuniões do painel; nada é enviado por WhatsApp.
import { buildWeeklyReport, weekRange } from "./report.mjs";
export { syncMeetings } from "./sync.mjs";
export { weekRange, buildWeeklyReport } from "./report.mjs";

// Resumo em texto de uma semana a partir do banco (comando local, só imprime).
export async function weeklyReport(rpc, { week, now = new Date() } = {}) {
  const range = weekRange(week, now);
  const rows = await rpc("meet_week", { p_from: range.from.toISOString(), p_to: range.to.toISOString() });
  return { ...buildWeeklyReport(rows || [], range), range };
}
