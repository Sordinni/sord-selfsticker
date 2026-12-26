# Graph Report - sord-selfsticker  (2026-12-13)

## Corpus Check
- 32 files · ~13,503 words
- Verdict: corpus is large enough that graph structure adds value.

## Summary
- 255 nodes · 394 edges · 13 communities (12 shown, 1 thin omitted)
- Extraction: 100% EXTRACTED · 0% INFERRED · 0% AMBIGUOUS · INFERRED: 1 edges (avg confidence: 0.8)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `681ed6bd`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- [[_COMMUNITY_Community 0|Community 0]]
- [[_COMMUNITY_Community 1|Community 1]]
- [[_COMMUNITY_Community 2|Community 2]]
- [[_COMMUNITY_Community 3|Community 3]]
- [[_COMMUNITY_Community 4|Community 4]]
- [[_COMMUNITY_Community 5|Community 5]]
- [[_COMMUNITY_Community 6|Community 6]]
- [[_COMMUNITY_Community 7|Community 7]]
- [[_COMMUNITY_Community 8|Community 8]]
- [[_COMMUNITY_Community 9|Community 9]]
- [[_COMMUNITY_Community 10|Community 10]]
- [[_COMMUNITY_Community 11|Community 11]]
- [[_COMMUNITY_Community 12|Community 12]]

## God Nodes (most connected - your core abstractions)
1. `SessionManager` - 16 edges
2. `config` - 12 edges
3. `sendAudioSticker()` - 12 edges
4. `getUserPrefs()` - 11 edges
5. `setUserPrefs()` - 10 edges
6. `WorkQueue` - 9 edges
7. `createStickerVideo()` - 7 edges
8. `cleanPhoneNumber()` - 7 edges
9. `resetUserPrefs()` - 7 edges
10. `Sord Self-Sticker Engine 🚀` - 7 edges

## Surprising Connections (you probably didn't know these)
- `downloadMedia()` --calls--> `downloadMediaMessage()`  [INFERRED]
  src/baileys/zero-sight.js → tests/self-chat.bun.spec.js
- `main()` --calls--> `cleanupStaleTempDirectories()`  [EXTRACTED]
  src/index.js → src/security/temp-files.js
- `downloadMedia()` --calls--> `readLimitedStream()`  [EXTRACTED]
  src/baileys/zero-sight.js → src/security/limited-stream.js
- `main()` --calls--> `createApp()`  [EXTRACTED]
  src/index.js → src/app.js
- `sendAudioSticker()` --calls--> `makeTempDirectory()`  [EXTRACTED]
  src/sticker/audio-sticker.js → src/security/temp-files.js

## Communities (13 total, 1 thin omitted)

### Community 0 - "Community 0"
Cohesion: 0.10
Nodes (18): FixedWindowLimiter, checkPairingLimits(), ipRequestMap, phoneCooldownMap, validateAndCleanPhone(), createApp(), app, cleanPhone (+10 more)

### Community 1 - "Community 1"
Cohesion: 0.09
Nodes (21): author, dependencies, cors, express, libphonenumber-js, node-webpmux, pino, pino-pretty (+13 more)

### Community 2 - "Community 2"
Cohesion: 0.06
Nodes (31): 1. Clonar e Instalar / Clone & Install, 2. Configuração / Configuration, 3. Iniciar o Servidor / Start the Server, 📡 API Endpoints, code:bash (git clone https://github.com/sordinni/sord-selfsticker.git), code:bash (docker-compose up -d --build), code:bash (cp .env.example .env), code:bash (npm start) (+23 more)

### Community 3 - "Community 3"
Cohesion: 0.11
Nodes (4): first, manager, mismatch, version

### Community 4 - "Community 4"
Cohesion: 0.11
Nodes (7): downloadMedia(), audioCalls, current, downloadMediaMessage(), sends, sock, updates

### Community 5 - "Community 5"
Cohesion: 0.23
Nodes (9): enforceOfflinePresence(), naruyaizumi(), MediaLimitError, readLimitedStream(), stalled, ev, presenceCalls, sentNodes (+1 more)

### Community 6 - "Community 6"
Cohesion: 0.25
Nodes (7): 1. Zero-Sight Guarantee (Privacidade Cega), 2. Trust Boundaries & Threat Model, 3. Sandboxing & Operational Hardening, 4. Reporting Security Vulnerabilities, code:block1 ([ WhatsApp WebSocket Event: messages.upsert ]), Invariants:, Security Policy & Architecture Model

### Community 8 - "Community 8"
Cohesion: 0.09
Nodes (33): cleanupStaleTempDirectories(), makeTempDirectory(), prefixes, config, __dirname, audioStickerPayload(), computeWaveform(), execFileAsync (+25 more)

### Community 9 - "Community 9"
Cohesion: 0.33
Nodes (5): 1. Non-Affiliation with WhatsApp / Meta, 2. Terms of Service & Account Safety, 3. Privacy & Zero-Sight Architecture, 4. "AS IS" Warranty, Legal Disclaimer & Terms of Use

### Community 10 - "Community 10"
Cohesion: 0.12
Nodes (16): BaileysVersion, createConnection(), logger, versionFetcher, attachedSockets, attachZeroSightHandler(), botSentMsgIds, mediaQueue (+8 more)

### Community 11 - "Community 11"
Cohesion: 0.32
Nodes (15): cleanPhoneNumber(), flushUserPrefs(), forgetUserPrefs(), getDefaultPrefs(), getPrefsFilePath(), getUserPrefs(), loadRaw(), normalizePrefs() (+7 more)

### Community 12 - "Community 12"
Cohesion: 0.18
Nodes (5): QueueFullError, WorkQueue, first, queue, second

## Knowledge Gaps
- **100 isolated node(s):** `name`, `version`, `description`, `main`, `type` (+95 more)
  These have ≤1 connection - possible missing edges or undocumented components.
- **1 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `downloadMedia()` connect `Community 4` to `Community 10`, `Community 5`?**
  _High betweenness centrality (0.079) - this node is a cross-community bridge._
- **Why does `SessionManager` connect `Community 7` to `Community 0`, `Community 10`?**
  _High betweenness centrality (0.070) - this node is a cross-community bridge._
- **What connects `name`, `version`, `description` to the rest of the system?**
  _100 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `Community 0` be split into smaller, more focused modules?**
  _Cohesion score 0.09971509971509972 - nodes in this community are weakly interconnected._
- **Should `Community 1` be split into smaller, more focused modules?**
  _Cohesion score 0.09090909090909091 - nodes in this community are weakly interconnected._
- **Should `Community 2` be split into smaller, more focused modules?**
  _Cohesion score 0.06451612903225806 - nodes in this community are weakly interconnected._
- **Should `Community 3` be split into smaller, more focused modules?**
  _Cohesion score 0.10526315789473684 - nodes in this community are weakly interconnected._