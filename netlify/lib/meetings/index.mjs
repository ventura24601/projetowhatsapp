// Ponto de entrada do módulo de reuniões (usado pelas funções agendadas e pelo comando local).
import { buildWeeklyReport, weekRange } from "./report.mjs";
import { deliver } from "./deliver.mjs";
export { syncMeetings } from "./sync.mjs";
export { weekRange, buildWeeklyReport } from "./report.mjs";

// Monta o relatório de uma semana a partir do banco; envia se send=true.
export async function weeklyReport(rpc, { week, send = false, now = new Date() } = {}) {
  const range = weekRange(week, now);
  const rows = await rpc("meet_week", { p_from: range.from.toISOString(), p_to: range.to.toISOString() });
  const report = buildWeeklyReport(rows || [], range);
  if (!send) return { ...report, range };
  const runtime = await rpc("meet_runtime", {});
  const result = await deliver(report.messages, runtime.settings, { title: report.title });
  await rpc("meet_log", { p_kind: "report", p_result: { week: range.from.toISOString(), ...result } });
  return { ...report, range, delivery: result };
}
