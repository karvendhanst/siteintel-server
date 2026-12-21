import amqp from 'amqplib';

export function parseAmqpUrls(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map((u) => String(u).trim()).filter(Boolean);
  return String(raw)
    .split(',')
    .map((u) => u.trim())
    .filter(Boolean);
}

export async function connectAmqpCluster(rawUrls, socketOptions = {}) {
  const urls = parseAmqpUrls(rawUrls);
  if (!urls.length) {
    throw new Error('No RabbitMQ connection URLs provided');
  }

  let lastError = null;

  for (let i = 0; i < urls.length; i++) {
    const url = urls[i];
    try {
      const conn = await amqp.connect(url, socketOptions);
      return conn;
    } catch (err) {
      lastError = err;
      const host = url.split('@')[1] || url;
      console.warn(
        `[RabbitMQ Cluster] Node connection failed (${host}): ${err.message}. Trying next node...`
      );
    }
  }

  throw (
    lastError || new Error(`Failed to connect to any RabbitMQ cluster node: ${urls.join(', ')}`)
  );
}
