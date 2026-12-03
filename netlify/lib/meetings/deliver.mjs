// Envio do relatório: WhatsApp pela Z-API (mesma integração dos números monitorados) ou webhook do n8n.
function zapiCreds(instance) {
  const redes = instance === "redes";
  const id = redes ? process.env.ZAPI_REDES_INSTANCE_ID : process.env.ZAPI_INSTANCE_ID;
  const token = redes ? process.env.ZAPI_REDES_TOKEN : process.env.ZAPI_TOKEN;
  if (!id || !token) throw new Error(`Credenciais Z-API da instância "${instance}" não configuradas`);
  return { id, token, client: process.env.ZAPI_CLIENT_TOKEN };
}

export async function deliver(messages, settings, { title } = {}) {
  const out = { channel: settings.delivery, sent: 0, errors: [] };
  if (settings.delivery === "webhook") {
    const url = process.env.REPORT_WEBHOOK_URL;
    if (!url) throw new Error("REPORT_WEBHOOK_URL não configurada");
    const r = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "reunioes", title, text: messages.join("\n\n"), messages, recipients: settings.recipients }),
    });
    if (!r.ok) out.errors.push(`webhook ${r.status}`);
    else out.sent = 1;
    return out;
  }
  if (!settings.recipients?.length) throw new Error("Nenhum destinatário cadastrado");
  const c = zapiCreds(settings.send_instance);
  for (const raw of settings.recipients) {
    const phone = raw.length <= 11 ? `55${raw}` : raw; // número salvo sem DDI → Brasil
    for (const message of messages) {
      const r = await fetch(`https://api.z-api.io/instances/${c.id}/token/${c.token}/send-text`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(c.client ? { "client-token": c.client } : {}) },
        body: JSON.stringify({ phone, message }),
      });
      if (r.ok) out.sent++;
      else out.errors.push(`${phone}: ${r.status} ${(await r.text()).slice(0, 120)}`);
    }
  }
  return out;
}
