import {
  jidNormalizedUser,
  extractMessageContent,
  downloadMediaMessage,
} from "@whiskeysockets/baileys";
import pino from "pino";
import os from "node:os";
import { config } from "../config.js";
import { sessionManager } from "./session-manager.js";
import { WorkQueue, QueueFullError } from "../security/work-queue.js";
import { MediaLimitError, readLimitedStream } from "../security/limited-stream.js";
import { isLiveMessage } from "../security/live-message.js";
import {
  createStickerImage,
  createStickerVideo,
  setStickerMetadata,
} from "../sticker/converter.js";
import { sendAudioSticker } from "../sticker/audio-sticker.js";
import {
  getUserPrefs,
  setUserPrefs,
  toggleUserPref,
  resetUserPrefs,
} from "../sticker/user-prefs.js";

const silentLogger = pino({ level: "silent" });
export const mediaQueue = new WorkQueue({
  concurrency: Math.max(1, Math.min(2, os.availableParallelism() - 1)),
  maxPending: 32,
  maxPerKey: 2,
});
const botSentMsgIds = new Set();
const attachedSockets = new WeakSet();

function normalizeJidIdentity(jid) {
  if (!jid || typeof jid !== "string") return "";
  const normalized = jidNormalizedUser(jid);
  if (!normalized) return "";
  const atIdx = normalized.indexOf("@");
  if (atIdx < 0) return "";
  const userPart = normalized.slice(0, atIdx).split("_")[0];
  let server = normalized.slice(atIdx + 1);
  if (server === "hosted") server = "s.whatsapp.net";
  else if (server === "hosted.lid") server = "lid";
  return `${userPart}@${server}`;
}

async function resolveLidMappingSelfMatch(sock, rawRemoteJid, normalizedRemote, cleanPhone, selfJids) {
  const mapping = sock?.signalRepository?.lidMapping;
  if (!mapping) return false;
  if (normalizedRemote.endsWith("@lid") && typeof mapping.getPNForLID === "function") {
    for (const candidate of new Set([rawRemoteJid, normalizedRemote])) {
      if (!candidate) continue;
      try {
        const pn = await mapping.getPNForLID(candidate);
        const normPn = normalizeJidIdentity(pn);
        if (normPn && selfJids.has(normPn)) {
          sock._selfstickerLid = normalizedRemote;
          return true;
        }
      } catch (_) {}
    }
  }
  if (typeof mapping.getLIDForPN === "function") {
    const pnCandidates = new Set([`${cleanPhone}@s.whatsapp.net`]);
    const myUserJid = normalizeJidIdentity(sock?.user?.id);
    if (myUserJid && myUserJid.endsWith("@s.whatsapp.net")) pnCandidates.add(myUserJid);
    for (const pn of pnCandidates) {
      try {
        const lid = await mapping.getLIDForPN(pn);
        const normLid = normalizeJidIdentity(lid);
        if (normLid) {
          selfJids.add(normLid);
          sock._selfstickerLid = normLid;
          if (normLid === normalizedRemote) return true;
        }
      } catch (_) {}
    }
  }
  return false;
}

/**
 * Registra o ID de mensagens enviadas pelo bot para evitar loops de eco no self-chat.
 * @param {any} sentMsg
 */
export function trackBotMessage(sentMsg) {
  if (sentMsg?.key?.id) {
    botSentMsgIds.add(sentMsg.key.id);
    const timer = setTimeout(() => botSentMsgIds.delete(sentMsg.key.id), 60000);
    timer.unref?.();
  }
}

/**
 * Envia mensagem de texto com rastreamento anti-eco.
 */
async function sendReply(sock, jid, text, quoted) {
  try {
    const sent = await sock.sendMessage(jid, { text }, { quoted });
    trackBotMessage(sent);
    return sent;
  } catch (err) {
    console.error("[ZeroSight] Falha ao enviar resposta de texto:", err.message);
  }
}

/**
 * Envia figurinha com rastreamento anti-eco.
 */
async function sendSticker(sock, jid, sticker, quoted, isAnimated = false) {
  try {
    const payload = isAnimated ? { sticker, isAnimated: true } : { sticker };
    const sent = await sock.sendMessage(jid, payload, { quoted });
    trackBotMessage(sent);
    return sent;
  } catch (err) {
    console.error("[ZeroSight] Falha ao enviar figurinha:", err.message);
  }
}

/**
 * Extrai texto limpo de uma mensagem.
 */
function extractText(content) {
  if (!content) return "";
  return (
    content.conversation ||
    content.extendedTextMessage?.text ||
    content.imageMessage?.caption ||
    content.videoMessage?.caption ||
    content.documentMessage?.caption ||
    ""
  ).trim();
}

/**
 * Baixa buffer de midia atraves do helper nativo com limite de tamanho e timeout.
 */
async function downloadMedia(sock, m, mediaNode, mediaType) {
  if (sock.downloadM) {
    try {
      const buffer = await sock.downloadM(mediaNode, mediaType);
      if (buffer && buffer.length > 0) return buffer;
    } catch (error) {
      if (error instanceof MediaLimitError) throw error;
    }
  }

  try {
    const stream = await downloadMediaMessage(
      m,
      "stream",
      {},
      {
        logger: silentLogger,
        reuploadRequest: sock.updateMediaMessage,
      }
    );
    const buffer = await readLimitedStream(stream, {
      maxBytes: config.maxMediaBytes,
      timeoutMs: 45000,
    });
    if (buffer.length > 0) return buffer;
  } catch (error) {
    if (error instanceof MediaLimitError) throw error;
  }

  return null;
}

/**
 * Conecta o ouvinte de eventos Zero-Sight ao socket Baileys.
 * INVARIANTES DE PRIVACIDADE E SEGURANCA:
 * - 100% das mensagens fora do self-chat do usuario sao descartadas na RAM.
 * - Ignora mensagens historicas/antigas sincronizadas ao reconectar.
 * - Suporta comandos de figurinhas (.s, .fig, .ssom, .alternar, .autosticker, .renomear, .status, .ajuda).
 *
 * @param {import('@whiskeysockets/baileys').WASocket} sock
 * @param {string} cleanPhone
 * @param {object} logger
 */
export function attachZeroSightHandler(sock, cleanPhone, logger = console) {
  if (sock && typeof sock === "object") {
    if (attachedSockets.has(sock)) return;
    attachedSockets.add(sock);
  }
  sock.ev.on("messages.upsert", async ({ messages }) => {
    for (const m of messages) {
      let isAudioStickerCommand = false;
      let replyJid = null;
      try {
        if (sock._selfstickerStopping || !m?.message || !isLiveMessage(m)) continue;

        // 1. Evita loops de eco causados por mensagens do proprio bot
        if (m.key?.id && botSentMsgIds.has(m.key.id)) {
          continue;
        }

        // 2. Identifica os JIDs do usuario logado
        const myPhoneJid = `${cleanPhone}@s.whatsapp.net`;
        const myUserJid = sock.user?.id ? jidNormalizedUser(sock.user.id) : null;
        const myLid = sock.user?.lid ? jidNormalizedUser(sock.user.lid) : (sock._selfstickerLid || null);

        const rawRemoteJid = m.key?.remoteJid || "";
        const remoteJidAlt = m.key?.remoteJidAlt || "";
        if (
          !rawRemoteJid.endsWith("@s.whatsapp.net") &&
          !rawRemoteJid.endsWith("@lid") &&
          !rawRemoteJid.endsWith("@hosted") &&
          !rawRemoteJid.endsWith("@hosted.lid")
        ) {
          continue;
        }

        // ZERO-SIGHT: descarta grupos e listas de transmissao imediatamente
        if (rawRemoteJid.endsWith("@g.us") || rawRemoteJid.endsWith("@broadcast")) {
          continue;
        }

        const normalizedRemote = normalizeJidIdentity(rawRemoteJid);
        const selfJids = new Set([myPhoneJid]);
        if (myUserJid) selfJids.add(normalizeJidIdentity(myUserJid));
        if (myLid) selfJids.add(normalizeJidIdentity(myLid));

        const matchedByPrimary = selfJids.has(normalizedRemote);
        const matchedByAlt = !matchedByPrimary && Boolean(remoteJidAlt && selfJids.has(normalizeJidIdentity(remoteJidAlt)));
        const matchedByLidMapping =
          !matchedByPrimary &&
          !matchedByAlt &&
          await resolveLidMappingSelfMatch(sock, rawRemoteJid, normalizedRemote, cleanPhone, selfJids);

        if (!matchedByPrimary && !matchedByAlt && !matchedByLidMapping) {
          continue;
        }

        const isDirectExactSelf =
          normalizedRemote === myPhoneJid ||
          (myUserJid && normalizedRemote === normalizeJidIdentity(myUserJid)) ||
          (myLid && normalizedRemote === normalizeJidIdentity(myLid)) ||
          matchedByLidMapping;
        const isLidRemote = rawRemoteJid.endsWith("@lid") || rawRemoteJid.endsWith("@hosted.lid");
        const remoteJid = isDirectExactSelf
          ? rawRemoteJid
          : isLidRemote
            ? (myLid || myUserJid || myPhoneJid)
            : (myUserJid || myPhoneJid);
        replyJid = remoteJid;

        // Desempacota mensagem efemera ou visualizacao unica
        const rawMsg = m.message;
        const content = extractMessageContent(rawMsg) || rawMsg;
        if (!content) continue;

        // Ignora figurinhas puras sem comando para evitar loops
        if (content.stickerMessage && !content.extendedTextMessage) {
          continue;
        }

        const text = extractText(content);
        const userPrefs = await getUserPrefs(cleanPhone);
        if (sock._selfstickerStopping) continue;

        // Contexto de mensagem citada (quoted) disponivel para todos os comandos
        const contextInfo =
          content.extendedTextMessage?.contextInfo ||
          content.imageMessage?.contextInfo ||
          content.videoMessage?.contextInfo ||
          content.documentMessage?.contextInfo;
        const quotedMsg = contextInfo?.quotedMessage;
        const quotedContent = quotedMsg ? extractMessageContent(quotedMsg) || quotedMsg : null;

        // =========================================================================
        // COMANDO 1: .alternar (Alterna entre modo esticado e original)
        // =========================================================================
        if (/^[./!]?alternar$/i.test(text)) {
          const newValue = await toggleUserPref(cleanPhone, "esticada");
          await sendReply(
            sock,
            remoteJid,
            `Modo esticado: ${newValue ? "Ativado" : "Desativado"}`,
            m
          );
          continue;
        }

        // =========================================================================
        // COMANDO 2: .autosticker [on|off]
        // =========================================================================
        const autoMatch = text.match(/^[./!]?autosticker(?:\s+(on|1|off|0))?$/i);
        if (autoMatch) {
          const opt = autoMatch[1]?.toLowerCase();
          if (opt === "on" || opt === "1") {
            await setUserPrefs(cleanPhone, { autosticker: true });
            await sendReply(sock, remoteJid, "Seu autosticker pessoal foi *ativado*.", m);
            continue;
          }
          if (opt === "off" || opt === "0") {
            await setUserPrefs(cleanPhone, { autosticker: false });
            await sendReply(sock, remoteJid, "Seu autosticker pessoal foi *desativado*.", m);
            continue;
          }

          const statusText = userPrefs.autosticker ? "*Ativado*" : "*Desativado*";
          const helpMsg =
            `*Configuracao de Autosticker*\n\n` +
            `Status atual: ${statusText}\n\n` +
            `Quando ativado, qualquer imagem ou video curto sem legenda que voce enviar sera convertido em figurinha automaticamente.\n\n` +
            `Para alterar o status, digite:\n` +
            `*.autosticker on* (para ativar)\n` +
            `*.autosticker off* (para desativar)`;
          await sendReply(sock, remoteJid, helpMsg, m);
          continue;
        }

        // =========================================================================
        // COMANDO 3: .renomear [Pack | Autor]
        // =========================================================================
        const renameMatch = text.match(/^[./!]?(?:renomear|rename|pack)(?:\s+(.+))?$/i);
        if (renameMatch) {
          const argsText = renameMatch[1]?.trim() || "";

          if (/^(reset|padrao|default)$/i.test(argsText)) {
            await resetUserPrefs(cleanPhone);
            await sendReply(
              sock,
              remoteJid,
              "Configuracoes de figurinha redefinidas para os valores padrao.",
              m
            );
            continue;
          }

          let newPack;
          let newAuthor;
          const quotesMatch = argsText.match(/"([^"]+)"\s+"([^"]+)"/);
          if (quotesMatch) {
            newPack = quotesMatch[1].trim();
            newAuthor = quotesMatch[2].trim();
          } else if (argsText.includes("|")) {
            const parts = argsText.split("|");
            newPack = parts[0].trim();
            newAuthor = parts.slice(1).join("|").trim();
          }

          if (newPack && newAuthor) {
            newPack = newPack.substring(0, 30);
            newAuthor = newAuthor.substring(0, 30);
            await setUserPrefs(cleanPhone, { pack: newPack, author: newAuthor });
            await sendReply(
              sock,
              remoteJid,
              `Configuracoes atualizadas com sucesso!\n\n*Pack:* ${newPack}\n*Autor:* ${newAuthor}`,
              m
            );
            continue;
          }

          const helpRename =
            `*Como configurar suas figurinhas*\n\n` +
            `Use o separador |:\n` +
            `*.renomear Nome do Pack | Nome do Autor*\n\n` +
            `*Exemplo:*\n` +
            `*.renomear Meus Stickers | Juan*\n\n` +
            `*Configuracao atual:*\n` +
            `Pack: *${userPrefs.pack}*\n` +
            `Autor: ${userPrefs.author ? `*${userPrefs.author}*` : "_(vazio)_"}`;
          await sendReply(sock, remoteJid, helpRename, m);
          continue;
        }

        // =========================================================================
        // COMANDO 4: .status / .ajuda / .menu
        // =========================================================================
        if (/^[./!]?(status)$/i.test(text)) {
          const statusInfo =
            `*Suas Preferencias no Sord Self-Sticker:*\n\n` +
            `- Autosticker: ${userPrefs.autosticker ? "*Ativado*" : "*Desativado*"}\n` +
            `- Modo Esticado: ${userPrefs.esticada ? "*Ativado*" : "*Desativado*"}\n` +
            `- Pacote (Pack): *${userPrefs.pack}*\n` +
            `- Autor: ${userPrefs.author ? `*${userPrefs.author}*` : "_(vazio)_"}`;
          await sendReply(sock, remoteJid, statusInfo, m);
          continue;
        }

        if (/^[./!]?(ajuda|menu|help)$/i.test(text)) {
          const menuInfo =
            `*Sord Self-Sticker - Guia de Comandos*\n\n` +
            `*Criacao de Figurinhas:*\n` +
            `- Envie qualquer imagem ou video (ate 10s)\n` +
            `- Ou responda a uma midia com *.s* ou *.fig*\n` +
            `- Responda a um video (ou envie com legenda) com *.ssom* para figurinha com audio\n` +
            `- Tamanho personalizado: *.s 26*, *.s 256*, etc.\n\n` +
            `*Configuracoes:*\n` +
            `- *.alternar* - Alterna modo esticado (Ativado/Desativado)\n` +
            `- *.autosticker on/off* - Liga/desliga conversao automatica\n` +
            `- *.renomear Pack | Autor* - Personaliza creditos do pacote\n` +
            `- *.status* - Mostra as preferencias atuais`;
          await sendReply(sock, remoteJid, menuInfo, m);
          continue;
        }

        // =========================================================================
        // COMANDO 5: .enviar (anuncio) [Owner apenas]
        // =========================================================================
        const enviarMatch = text.match(
          /^[./!]?(?:enviar|sejabot-enviar|broadcastself)(?:[\s\r\n]+([\s\S]+)|(\([\s\S]*\)))?$/is
        );
        if (enviarMatch) {
          const isOwner =
            cleanPhone === "32472916180" ||
            remoteJid.includes("32472916180") ||
            remoteJid.includes("14418691801217") ||
            config.owners.includes(cleanPhone);

          if (!isOwner) {
            await sendReply(sock, remoteJid, "Apenas o dono do bot pode usar este comando.", m);
            continue;
          }

          let announcement = (enviarMatch[1] || enviarMatch[2] || "").trim();
          if (announcement.startsWith("(") && announcement.endsWith(")")) {
            announcement = announcement.slice(1, -1).trim();
          }

          if (!announcement && quotedContent) {
            announcement = extractText(quotedContent);
          }

          if (!announcement) {
            await sendReply(
              sock,
              remoteJid,
              "Uso incorreto.\n\nComo usar:\n.enviar (sua mensagem de anuncio aqui)\n\nExemplo:\n.enviar O selfbot foi atualizado!\n\nDica: Voce tambem pode responder a uma mensagem de texto com .enviar",
              m
            );
            continue;
          }

          await sendReply(
            sock,
            remoteJid,
            "Iniciando transmissao do comunicado para todos os usuarios cadastrados no Selfbot...",
            m
          );

          const result = await sessionManager.broadcast(announcement);

          let report =
            `*RELATORIO DE ENVIO - SELFBOT*\n\n` +
            `- Total de cadastrados: ${result.total}\n` +
            `- Enviados com sucesso: ${result.successCount}\n` +
            `- Falhas: ${result.failedCount}`;

          if (result.failures.length > 0) {
            report +=
              `\n\n*Detalhes das falhas:*\n` +
              result.failures
                .slice(0, 15)
                .map((f, i) => `${i + 1}. +${f.phone}: ${f.error}`)
                .join("\n");
          }

          await sendReply(sock, remoteJid, report, m);
          continue;
        }

        // =========================================================================
        // 6. DETECCAO DE MIDIA E COMANDOS DE FIGURINHA (.s / .fig / .ssom / autosticker)
        // =========================================================================
        const isStickerCommand = /^[./!]?(s|fig|sticker|f|figurinha)(?:\s+|$)/i.test(text);
        isAudioStickerCommand = /^[./!]?ssom\s*$/i.test(text);

        // Identifica tamanho personalizado (.s 26, .s 256, .s 128x128)
        let customSizeImage = 512;
        let customSizeVideo = 210;
        const sizeMatch = text.match(/(?:[./!]?(?:s|sticker|fig|figurinha))\s+(?:(\d+)[xX]\d+|(\d+))/i);
        if (sizeMatch) {
          const parsedSize = parseInt(sizeMatch[1] || sizeMatch[2], 10);
          if (parsedSize > 0) {
            customSizeImage = Math.min(1024, Math.max(16, parsedSize));
            customSizeVideo = Math.min(512, Math.max(16, parsedSize));
          }
        }

        // Midia direta na mensagem (inclui video circular ptvMessage)
        const directImage = content.imageMessage;
        const directVideo = content.videoMessage || content.ptvMessage;
        const directDoc = content.documentMessage;
        const isDirectImage =
          Boolean(directImage) || (directDoc && directDoc.mimetype?.startsWith("image/"));
        const isDirectVideo =
          Boolean(directVideo) || (directDoc && directDoc.mimetype?.startsWith("video/"));

        // Midia citada (quoted)
        const quotedImage = quotedContent?.imageMessage;
        const quotedVideo = quotedContent?.videoMessage || quotedContent?.ptvMessage;
        const quotedDoc = quotedContent?.documentMessage;
        const quotedSticker =
          quotedContent?.stickerMessage || quotedContent?.audioStickerMessage?.message?.stickerMessage;
        const isQuotedImage =
          Boolean(quotedImage) || (quotedDoc && quotedDoc.mimetype?.startsWith("image/"));
        const isQuotedVideo =
          Boolean(quotedVideo) || (quotedDoc && quotedDoc.mimetype?.startsWith("video/"));
        const isQuotedSticker = Boolean(quotedSticker);

        let targetNode = null;
        let isImage = false;
        let isVideo = false;
        let isSticker = false;
        let sourceMsgForDownload = m;

        if (isDirectImage || isDirectVideo) {
          targetNode = directImage || directVideo || directDoc;
          isImage = isDirectImage;
          isVideo = isDirectVideo;
        } else if (
          (isStickerCommand || isAudioStickerCommand) &&
          (isQuotedImage || isQuotedVideo || isQuotedSticker)
        ) {
          targetNode = quotedImage || quotedVideo || quotedDoc || quotedSticker;
          isImage = isQuotedImage;
          isVideo = isQuotedVideo;
          isSticker = isQuotedSticker;
          const quotedKey = contextInfo?.stanzaId
            ? {
                remoteJid: rawRemoteJid,
                fromMe: !contextInfo.participant,
                id: contextInfo.stanzaId,
                ...(contextInfo.participant ? { participant: contextInfo.participant } : {}),
              }
            : m.key;
          sourceMsgForDownload = { key: quotedKey, message: quotedMsg };
        }

        // Se nao ha midia elegivel, encerra processamento
        if (!targetNode) {
          if (isAudioStickerCommand) {
            await sendReply(
              sock,
              remoteJid,
              "Responda a um vídeo ou envie um vídeo com .ssom na legenda.",
              m
            );
          } else if (isStickerCommand) {
            await sendReply(
              sock,
              remoteJid,
              "⚠️ Responda a uma imagem, vídeo curto ou figurinha com *.s* para converter.",
              m
            );
          }
          continue;
        }

        if (isAudioStickerCommand && !isVideo) {
          await sendReply(
            sock,
            remoteJid,
            "A figurinha com áudio precisa de um vídeo com som.",
            m
          );
          continue;
        }

        // Se for midia direta sem legenda, so converte se o autosticker estiver ativo
        const hasCaption = Boolean(text);
        if (!isStickerCommand && !isAudioStickerCommand && !hasCaption && !userPrefs.autosticker) {
          continue;
        }

        // Validacao de duracao para videos (anti-DoS e limite do WhatsApp)
        if (isVideo && !isAudioStickerCommand && (targetNode.seconds > 15 || directVideo?.seconds > 15)) {
          await sendReply(
            sock,
            remoteJid,
            "⚠️ O vídeo é muito longo. Envie um vídeo ou GIF com até 10 segundos para figurinha animada.",
            m
          );
          continue;
        }

        if (Number(targetNode.fileLength) > config.maxMediaBytes) {
          await sendReply(sock, remoteJid, "A mídia excede o limite de 32 MB.", m);
          continue;
        }

        await mediaQueue.run(cleanPhone, async () => {
          // Reage com ampulheta para indicar processamento
          try {
            await sock.sendMessage(remoteJid, {
              react: { text: "⏳", key: m.key },
            });
          } catch (_) {}

          // Baixa o buffer da midia
          const mediaBuffer = await downloadMedia(
            sock,
            sourceMsgForDownload,
            targetNode,
            isImage ? "image" : isVideo ? "video" : "sticker"
          );

          if (!mediaBuffer || mediaBuffer.length === 0) {
            logger.warn(`[ZeroSight] Nao foi possivel baixar midia em ${cleanPhone}`);
            await sendReply(
              sock,
              remoteJid,
              "⚠️ Não foi possível baixar esta mídia. Tente reenviar o vídeo ou a imagem.",
              m
            );
            return;
          }

          if (isAudioStickerCommand) {
            await sendAudioSticker(sock, remoteJid, mediaBuffer, {
              seconds: targetNode.seconds,
              stretched: userPrefs.esticada,
              pack: userPrefs.pack,
              author: userPrefs.author,
              quoted: m,
              track: trackBotMessage,
            });
            try {
              await sock.sendMessage(remoteJid, {
                react: { text: "✅", key: m.key },
              });
            } catch (_) {}
            return;
          }

          let stickerResult;
          if (isSticker) {
            stickerResult = await setStickerMetadata(
              mediaBuffer,
              userPrefs.pack,
              userPrefs.author
            );
          } else if (isImage) {
            stickerResult = await createStickerImage(
              mediaBuffer,
              userPrefs.pack,
              userPrefs.author,
              userPrefs.esticada,
              customSizeImage
            );
          } else if (isVideo) {
            stickerResult = await createStickerVideo(
              mediaBuffer,
              userPrefs.pack,
              userPrefs.author,
              userPrefs.esticada,
              customSizeVideo
            );
          }

          if (!stickerResult) {
            logger.warn(`[ZeroSight] Falha ao converter figurinha para ${cleanPhone}`);
            throw new Error("Não foi possível converter a figurinha.");
          }

          const sent = await sendSticker(sock, remoteJid, stickerResult, m, Boolean(isVideo));
          if (!sent) throw new Error("Envio de figurinha não confirmado.");

          try {
            await sock.sendMessage(remoteJid, {
              react: { text: "✅", key: m.key },
            });
          } catch (_) {}
        });
      } catch (err) {
        if (sock._selfstickerStopping) continue;
        if (err instanceof QueueFullError) {
          await sendReply(
            sock,
            m.key?.remoteJid,
            "A fila de mídia está cheia. Tente novamente mais tarde.",
            m
          );
          continue;
        }
        if (err instanceof MediaLimitError) {
          await sendReply(
            sock,
            m.key?.remoteJid,
            "A mídia excedeu o tamanho ou o tempo permitido.",
            m
          );
          continue;
        }
        if (err?.audioStickerSendAttempted) {
          await sendReply(
            sock,
            m.key?.remoteJid,
            "O envio não foi confirmado. Confira a conversa antes de repetir.",
            m
          );
          continue;
        }
        if (isAudioStickerCommand) {
          await sendReply(
            sock,
            m.key?.remoteJid,
            "Não foi possível criar a figurinha com áudio. Verifique se o vídeo contém som e tente novamente.",
            m
          );
          continue;
        }
        logger.error({ err }, `[ZeroSight] Erro ao processar mensagem no self-chat de ${cleanPhone}`);
        if (replyJid && err?.output?.statusCode !== 428) {
          await sendReply(
            sock,
            replyJid,
            "⚠️ Não foi possível criar a figurinha agora. Tente reenviar a mídia ou usar um vídeo mais curto (até 10s).",
            m
          );
        }
      }
    }
  });
}
