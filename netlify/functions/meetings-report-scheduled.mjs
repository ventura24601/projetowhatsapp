// Monitor de reuniões: relatório da semana anterior toda segunda às 8h (Brasília = UTC-3).
import { weeklyReport } from "../lib/meetings/index.mjs";
import { adminRpc } from "../lib/supabase.mjs";

export default async () => {
  const runtime = await adminRpc("meet_runtime", {});
  if (!runtime.settings.report_enabled) return Response.json({ ok: true, skipped: "relatório desligado" });
  try {
    const r = await weeklyReport(adminRpc, { send: true });
    console.log("[meetings:report]", JSON.stringify({ title: r.title, delivery: r.delivery }));
    return Response.json({ ok: true, title: r.title, delivery: r.delivery });
  } catch (e) {
    await adminRpc("meet_log", { p_kind: "report", p_result: { ok: false, error: e.message } });
    console.log("[meetings:report] erro", e.message);
    return Response.json({ ok: false, error: e.message });
  }
};

export const config = { schedule: "0 11 * * 1" };
