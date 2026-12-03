import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { enforceOfflinePresence } from "../src/baileys/socket.js";

test("enforceOfflinePresence forces unavailable presence across all paths when markOnlineOnConnect is false", async () => {
  const ev = new EventEmitter();
  const presenceCalls = [];
  const sentNodes = [];
  const sock = {
    ev,
    user: { id: "5511999999999:1@s.whatsapp.net" },
    sendPresenceUpdate: async (type, toJid) => {
      presenceCalls.push({ type, toJid });
    },
    sendNode: async (node) => {
      sentNodes.push(node);
    },
    end: () => {},
  };

  enforceOfflinePresence(sock, { markOnlineOnConnect: false });

  await sock.sendPresenceUpdate("available");
  await sock.sendNode({ tag: "presence", attrs: { name: "Teste" } });
  ev.emit("connection.update", { connection: "open" });
  ev.emit("connection.update", { isOnline: true });
  ev.emit("creds.update", { me: { name: "Teste" } });
  await new Promise((resolve) => setTimeout(resolve, 10));

  assert.ok(presenceCalls.length >= 4);
  assert.ok(presenceCalls.every((call) => call.type === "unavailable"));
  assert.deepEqual(sentNodes, [
    { tag: "presence", attrs: { name: "Teste", type: "unavailable" } },
  ]);

  ev.emit("connection.update", { connection: "close" });
  sock.end();
});

test("enforceOfflinePresence leaves sockets untouched when markOnlineOnConnect is true", async () => {
  const presenceCalls = [];
  const sock = {
    ev: new EventEmitter(),
    sendPresenceUpdate: async (type) => {
      presenceCalls.push(type);
    },
  };

  enforceOfflinePresence(sock, { markOnlineOnConnect: true });
  await sock.sendPresenceUpdate("available");
  assert.deepEqual(presenceCalls, ["available"]);
});
