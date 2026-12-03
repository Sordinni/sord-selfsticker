import makeWASocket, { downloadContentFromMessage } from "@whiskeysockets/baileys";
import { Buffer } from "node:buffer";
import { config } from "../config.js";
import { MediaLimitError, readLimitedStream } from "../security/limited-stream.js";

const OFFLINE_PRESENCE_REFRESH_MS = 10 * 60 * 1000;

/**
 * Garante que sessões companion nunca marquem presença "available", evitando a
 * supressão de notificações push no celular do usuário.
 */
export function enforceOfflinePresence(conn, connectionOptions = {}) {
  if (!conn || connectionOptions?.markOnlineOnConnect !== false || conn.__offlinePresenceGuarded) {
    return conn;
  }
  conn.__offlinePresenceGuarded = true;

  if (typeof conn.sendPresenceUpdate === "function") {
    const rawSendPresenceUpdate = conn.sendPresenceUpdate.bind(conn);
    conn.sendPresenceUpdate = (type, toJid) => {
      const safeType = type === "available" ? "unavailable" : type;
      return rawSendPresenceUpdate(safeType, toJid);
    };
  }

  if (typeof conn.sendNode === "function") {
    const rawSendNode = conn.sendNode.bind(conn);
    conn.sendNode = (node, ...rest) => {
      if (node?.tag === "presence" && node?.attrs?.type !== "unavailable") {
        return rawSendNode(
          {
            ...node,
            attrs: { ...(node.attrs || {}), type: "unavailable" },
          },
          ...rest
        );
      }
      return rawSendNode(node, ...rest);
    };
  }

  const sendUnavailable = () => {
    if (typeof conn.sendPresenceUpdate === "function") {
      Promise.resolve(conn.sendPresenceUpdate("unavailable")).catch(() => {});
    }
  };

  let keepOfflineTimer = null;
  const clearKeepOfflineTimer = () => {
    if (keepOfflineTimer) {
      clearInterval(keepOfflineTimer);
      keepOfflineTimer = null;
    }
  };

  if (typeof conn.end === "function") {
    const rawEnd = conn.end.bind(conn);
    conn.end = (...args) => {
      clearKeepOfflineTimer();
      return rawEnd(...args);
    };
  }

  conn.ev?.on?.("connection.update", (update) => {
    if (!update) return;
    if (update.connection === "close") {
      clearKeepOfflineTimer();
      return;
    }
    if (update.isOnline === true || update.connection === "open") {
      sendUnavailable();
    }
    if (update.connection === "open" && !keepOfflineTimer) {
      keepOfflineTimer = setInterval(() => {
        if (conn.user?.id) sendUnavailable();
      }, OFFLINE_PRESENCE_REFRESH_MS);
      keepOfflineTimer.unref?.();
    }
  });

  conn.ev?.on?.("creds.update", (update) => {
    if (update?.me?.name && conn.user?.id) {
      sendUnavailable();
    }
  });

  return conn;
}

/**
 * Socket wrapper com download limitado por tamanho e tempo.
 */
export function naruyaizumi(connectionOptions) {
  const conn = makeWASocket(connectionOptions);
  enforceOfflinePresence(conn, connectionOptions);

  conn.downloadM = async (m, type) => {
    if (!m || !(m.url || m.directPath)) return Buffer.alloc(0);
    try {
      const stream = await downloadContentFromMessage(m, type);
      return await readLimitedStream(stream, {
        maxBytes: config.maxMediaBytes,
        timeoutMs: 45000,
      });
    } catch (error) {
      if (error instanceof MediaLimitError) throw error;
      return Buffer.alloc(0);
    }
  };

  return conn;
}
