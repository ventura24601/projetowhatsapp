// Monitor de reuniões: todo dia às 7h (Brasília = UTC-3) relê log do Meet + agendas dos últimos 3 dias.
import { syncMeetings } from "../lib/meetings/index.mjs";
import { adminRpc } from "../lib/supabase.mjs";

export default async () => {
  const r = await syncMeetings(adminRpc, { days: 3 });
  const { rows, scheduledList, executives, ...summary } = r;
  console.log("[meetings:sync]", JSON.stringify(summary));
  return Response.json(summary);
};

export const config = { schedule: "0 10 * * *" };
