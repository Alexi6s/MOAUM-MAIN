// Outbound notifications via a generic JSON webhook (Slack / Teams / Discord-compatible `text` field).
import { log } from './log.js';

export function createNotifier({ store }) {
  async function post(url, body) {
    const res = await fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'CampusResilience/2.0' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`Webhook responded HTTP ${res.status}`);
  }

  /** Fire-and-forget notification. Suppressed during maintenance mode unless force=true. */
  function notify(text, payload = {}, { force = false } = {}) {
    const s = store.data.settings;
    if (!s?.webhookUrl) return;
    if (s.maintenanceMode && !force) return;
    post(s.webhookUrl, { text, content: text, source: 'campus-resilience', university: s.universityName, ...payload })
      .catch((e) => log.warn(`Notification webhook failed: ${e.message}`));
  }

  async function test() {
    const s = store.data.settings;
    if (!s?.webhookUrl) throw new Error('No webhook URL configured');
    await post(s.webhookUrl, { text: 'CampusResilience test notification: webhook is working.', content: 'CampusResilience test notification: webhook is working.', source: 'campus-resilience', test: true });
  }

  return { notify, test, post };
}
