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
const PHONE_NUMBER = "201030675076"; 

const app = express();
const PORT = process.env.PORT || 8000;
app.get('/', (req, res) => res.send('Bot is running 24/7!'));
app.listen(PORT, () => console.log(`Server listening on port ${PORT}`));

// Store incoming messages in memory to extract View Once media
const messageStore = new Map();

function unwrapMessage(msg) {
    if (!msg) return null;
    let m = msg;
    while (
        m.ephemeralMessage?.message ||
        m.viewOnceMessage?.message ||
        m.viewOnceMessageV2?.message ||
        m.viewOnceMessageV2Extension?.message
    ) {
        m = m.ephemeralMessage?.message ||
            m.viewOnceMessage?.message ||
            m.viewOnceMessageV2?.message ||
            m.viewOnceMessageV2Extension?.message;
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
                console.log(`\nYour Pairing Code: ${code}\n`);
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
            if (shouldReconnect) startBot();
        } else if (connection === 'open') {
            console.log('Bot connected successfully and is now online!');
        }
    });

    sock.ev.on('messages.upsert', async ({ messages }) => {
        try {
            for (const msg of messages) {
                if (!msg.message) continue;

                // Cache every message immediately upon arrival
                if (msg.key?.id) {
                    messageStore.set(msg.key.id, msg);
                    if (messageStore.size > 1000) {
                        const firstKey = messageStore.keys().next().value;
                        messageStore.delete(firstKey);
                    }
                }

                const remoteJid = msg.key.remoteJid;
                const unwrapped = unwrapMessage(msg.message);
                const text = (unwrapped?.conversation || unwrapped?.extendedTextMessage?.text || "").trim();

                // Trigger on "+اظهار" or ".كشف"
                if (text === '+اظهار' || text === '.كشف') {
                    const contextInfo = unwrapped?.extendedTextMessage?.contextInfo;
                    const stanzaId = contextInfo?.stanzaId;

                    if (!stanzaId) continue;

                    // Get the original message from memory store first
                    const cachedMsg = messageStore.get(stanzaId);
                    const rawMediaContainer = cachedMsg?.message || contextInfo?.quotedMessage;

                    if (!rawMediaContainer) {
                        await sock.sendMessage(remoteJid, { text: 'Message not found in bot memory.' }, { quoted: msg });
                        continue;
                    }

                    const mediaContent = unwrapMessage(rawMediaContainer);
                    const imageMessage = mediaContent?.imageMessage;
                    const videoMessage = mediaContent?.videoMessage;
                    const audioMessage = mediaContent?.audioMessage;

                    if (!imageMessage && !videoMessage && !audioMessage) {
                        await sock.sendMessage(remoteJid, { text: 'Quoted message is not a photo, video, or voice note.' }, { quoted: msg });
                        continue;
                    }

                    const targetMsg = cachedMsg || {
                        key: {
                            remoteJid: remoteJid,
                            id: stanzaId,
                            fromMe: false,
                            participant: contextInfo.participant
                        },
                        message: mediaContent
                    };

                    const buffer = await downloadMediaMessage(
                        targetMsg,
                        'buffer',
                        {},
                        {
                            logger: pino({ level: 'silent' }),
                            reuploadRequest: sock.updateMediaMessage
                        }
                    );

                    if (imageMessage) {
                        await sock.sendMessage(remoteJid, { image: buffer, caption: imageMessage.caption || '' }, { quoted: msg });
                    } else if (videoMessage) {
                        await sock.sendMessage(remoteJid, { video: buffer, caption: videoMessage.caption || '' }, { quoted: msg });
                    } else if (audioMessage) {
                        await sock.sendMessage(remoteJid, { audio: buffer, ptt: true, mimetype: 'audio/mp4' }, { quoted: msg });
                    }
                }
            }
        } catch (error) {
            console.error('Error:', error.message);
        }
    });
}

startBot();
