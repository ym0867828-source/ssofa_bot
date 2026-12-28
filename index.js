const {
    default: makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    downloadMediaMessage,
    fetchLatestBaileysVersion
} = require('@whiskeysockets/baileys');
const pino = require('pino');
const express = require('express');

// Enter your phone number in international format without + (e.g., 201012345678)
const PHONE_NUMBER = "201030675076
    "; 

const app = express();
const PORT = process.env.PORT || 8000;
app.get('/', (req, res) => res.send('ssofa_bot is running 24/7!'));
app.listen(PORT, () => console.log(`Server listening on port ${PORT}`));

// Store incoming messages to recover deleted ones
const messageStore = new Map();
const SIGNATURE = "\n\n_made by ssofa_";

function unwrapMessage(msg) {
    if (!msg) return null;
    let m = msg;
    while (
        m.ephemeralMessage?.message ||
        m.viewOnceMessage?.message ||
        m.viewOnceMessageV2?.message ||
        m.viewOnceMessageV2Extension?.message ||
        m.documentWithCaptionMessage?.message
    ) {
        m = m.ephemeralMessage?.message ||
            m.viewOnceMessage?.message ||
            m.viewOnceMessageV2?.message ||
            m.viewOnceMessageV2Extension?.message ||
            m.documentWithCaptionMessage?.message;
    }
    return m;
}

async function startBot() {
    const { state, saveCreds } = await useMultiFileAuthState('auth_info');
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
        version,
        logger: pino({ level: 'silent' }),
        printQRInTerminal: false,
        auth: state,
        browser: ["Ubuntu", "Chrome", "20.0.04"],
        getMessage: async (key) => {
            const cached = messageStore.get(key.id);
            return cached ? cached.message : undefined;
        }
    });

    if (!sock.authState.creds.registered) {
        setTimeout(async () => {
            try {
                let code = await sock.requestPairingCode(PHONE_NUMBER);
                code = code?.match(/.{1,4}/g)?.join("-") || code;
                console.log(`\n========================================`);
                console.log(`Your Pairing Code: ${code}`);
                console.log(`========================================\n`);
            } catch (err) {
                console.error("Pairing code error:", err);
            }
        }, 3000);
    }

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', (update) => {
        const { connection, lastDisconnect } = update;
        if (connection === 'close') {
            const shouldReconnect = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
            console.log('Connection closed. Reconnecting...', shouldReconnect);
            if (shouldReconnect) startBot();
        } else if (connection === 'open') {
            console.log('Bot connected successfully and is now online!');
        }
    });

    sock.ev.on('messages.upsert', async ({ messages }) => {
        try {
            for (const msg of messages) {
                if (!msg.message) continue;

                const remoteJid = msg.key.remoteJid;
                const unwrapped = unwrapMessage(msg.message);
                const myJid = sock.user.id.split(':')[0] + '@s.whatsapp.net';

                // 1. ANTI-DELETE DETECTION (When someone deletes a message)
                const protocolMsg = unwrapped?.protocolMessage;
                if (protocolMsg && protocolMsg.type === 0 && protocolMsg.key?.id) {
                    const deletedId = protocolMsg.key.id;
                    const originalMsg = messageStore.get(deletedId);

                    if (originalMsg && !originalMsg.key.fromMe) {
                        const origContent = unwrapMessage(originalMsg.message);
                        const senderNumber = (originalMsg.key.participant || originalMsg.key.remoteJid).split('@')[0];
                        const header = `🗑️ *Deleted Message Detected*\nFrom: @${senderNumber}\n\n`;

                        const origText = origContent?.conversation || origContent?.extendedTextMessage?.text;
                        const origImage = origContent?.imageMessage;
                        const origVideo = origContent?.videoMessage;
                        const origAudio = origContent?.audioMessage;

                        if (origText) {
                            await sock.sendMessage(myJid, {
                                text: header + origText + SIGNATURE,
                                mentions: [originalMsg.key.participant || originalMsg.key.remoteJid]
                            });
                        } else if (origImage) {
                            const buffer = await downloadMediaMessage(originalMsg, 'buffer', {}, { logger: pino({ level: 'silent' }) });
                            await sock.sendMessage(myJid, {
                                image: buffer,
                                caption: header + (origImage.caption || '') + SIGNATURE,
                                mentions: [originalMsg.key.participant || originalMsg.key.remoteJid]
                            });
                        } else if (origVideo) {
                            const buffer = await downloadMediaMessage(originalMsg, 'buffer', {}, { logger: pino({ level: 'silent' }) });
                            await sock.sendMessage(myJid, {
                                video: buffer,
                                caption: header + (origVideo.caption || '') + SIGNATURE,
                                mentions: [originalMsg.key.participant || originalMsg.key.remoteJid]
                            });
                        } else if (origAudio) {
                            const buffer = await downloadMediaMessage(originalMsg, 'buffer', {}, { logger: pino({ level: 'silent' }) });
                            await sock.sendMessage(myJid, {
                                text: header + "🎤 *Deleted Voice Note*" + SIGNATURE,
                                mentions: [originalMsg.key.participant || originalMsg.key.remoteJid]
                            });
                            await sock.sendMessage(myJid, { audio: buffer, ptt: true, mimetype: 'audio/mp4' });
                        }
                    }
                    continue;
                }

                // Cache every incoming message in memory
                if (msg.key?.id && remoteJid !== 'status@broadcast') {
                    messageStore.set(msg.key.id, msg);
                    if (messageStore.size > 1500) {
                        const firstKey = messageStore.keys().next().value;
                        messageStore.delete(firstKey);
                    }
                }

                // 2. STATUS SAVER (Reply to any status with "+حفظ" or ".save")
                const text = (unwrapped?.conversation || unwrapped?.extendedTextMessage?.text || "").trim();
                if (text === '+حفظ' || text.toLowerCase() === '.save') {
                    const contextInfo = unwrapped?.extendedTextMessage?.contextInfo;
                    const quotedMsg = contextInfo?.quotedMessage;

                    if (contextInfo?.remoteJid === 'status@broadcast' && quotedMsg) {
                        const statusContent = unwrapMessage(quotedMsg);
                        const imageMessage = statusContent?.imageMessage;
                        const videoMessage = statusContent?.videoMessage;
                        const statusText = statusContent?.extendedTextMessage?.text || statusContent?.conversation;

                        const targetStatus = {
                            key: {
                                remoteJid: 'status@broadcast',
                                id: contextInfo.stanzaId,
                                participant: contextInfo.participant
                            },
                            message: statusContent
                        };

                        if (imageMessage) {
                            const buffer = await downloadMediaMessage(targetStatus, 'buffer', {}, { logger: pino({ level: 'silent' }) });
                            await sock.sendMessage(myJid, {
                                image: buffer,
                                caption: (imageMessage.caption || '📥 *Saved Status*') + SIGNATURE
                            });
                        } else if (videoMessage) {
                            const buffer = await downloadMediaMessage(targetStatus, 'buffer', {}, { logger: pino({ level: 'silent' }) });
                            await sock.sendMessage(myJid, {
                                video: buffer,
                                caption: (videoMessage.caption || '📥 *Saved Status*') + SIGNATURE
                            });
                        } else if (statusText) {
                            await sock.sendMessage(myJid, {
                                text: `📥 *Saved Text Status:*\n\n${statusText}` + SIGNATURE
                            });
                        }
                    }
                }
            }
        } catch (error) {
            console.error('Error:', error.message);
        }
    });
}

startBot();
