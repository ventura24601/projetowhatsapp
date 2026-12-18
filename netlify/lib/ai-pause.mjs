// Pausa geral da IA (botão no painel). As rotinas consultam antes de enviar qualquer lote ao modelo.
export async function aiPaused(rpc) {
  const s = await rpc("ai_status", {});
  return Boolean(s?.paused);
}
export const PAUSED = { ok: true, submitted: 0, paused: true, skipped: "IA pausada no painel" };
