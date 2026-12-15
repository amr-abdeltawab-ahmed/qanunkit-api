import { Agent as HttpAgent } from "node:http";
import { Agent as HttpsAgent } from "node:https";

/**
 * Outbound HTTP agents for NCAR calls and downloads. Node's global agent closes sockets idle for
 * 5 s, which silently cut every request to 5 s regardless of the configured timeouts. These
 * agents have no socket timeout of their own, so NCAR_TIMEOUT_MS / DOWNLOAD_TIMEOUT_MS govern.
 * (The http agent is only used by tests against the local fake source.)
 */
export const httpAgent = new HttpAgent({ keepAlive: true });
export const httpsAgent = new HttpsAgent({ keepAlive: true });
