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

// Temporary memory store to save messages upon arrival before they are opened
const messageStore = new Map();

async function startBot() {
    const { state, saveCreds } = await useMultiFileAuthState('auth_info');
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
        version,
        logger: pino({ level: 'silent' }),
        printQRInTerminal: false,
        auth: state,
        browser: ["Android", "Chrome", "120.0.0"]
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
            const msg = messages[0];
            if (!msg.message) return;

            // Cache incoming message by ID
            if (msg.key?.id) {
                messageStore.set(msg.key.id, msg);
                if (messageStore.size > 500) {
                    const firstKey = messageStore.keys().next().value;
                    messageStore.delete(firstKey);
                }
            }

            const remoteJid = msg.key.remoteJid;
            const text = (msg.message.conversation || msg.message.extendedTextMessage?.text || "").trim();

            // Trigger on "+اظهار" or ".vv"
            if (text === '+اظهار' || text.toLowerCase() === '.vv') {
                const contextInfo = msg.message.extendedTextMessage?.contextInfo;
                const stanzaId = contextInfo?.stanzaId;

                if (!stanzaId) return;

                // Retrieve original message from cache or quoted message
                const originalMsg = messageStore.get(stanzaId);
                const rawMessage = originalMsg?.message || contextInfo?.quotedMessage;

                if (!rawMessage) {
                    return await sock.sendMessage(remoteJid, { text: 'Error: Message data not found.' }, { quoted: msg });
                }

                // Extract View Once media content
                const viewOnceContent = 
                    rawMessage.viewOnceMessageV2Extension?.message ||
                    rawMessage.viewOnceMessageV2?.message || 
                    rawMessage.viewOnceMessage?.message || 
                    rawMessage;

                const imageMessage = viewOnceContent?.imageMessage;
                const videoMessage = viewOnceContent?.videoMessage;

                if (!imageMessage && !videoMessage) {
                    return await sock.sendMessage(remoteJid, { text: 'Error: Quoted message is not a View Once photo or video.' }, { quoted: msg });
                }

                // Check if media URL/path is still valid
                const mediaObj = imageMessage || videoMessage;
                if (!mediaObj.directPath && !mediaObj.url) {
                    return await sock.sendMessage(remoteJid, { text: 'Error: Media already opened and expired before caching.' }, { quoted: msg });
                }

                const targetMsg = originalMsg || {
                    key: {
                        remoteJid: remoteJid,
                        id: stanzaId,
                        participant: contextInfo.participant
                    },
                    message: viewOnceContent
                };

                const buffer = await downloadMediaMessage(
                    targetMsg,
                    'buffer',
                    {},
                    { logger: pino({ level: 'silent' }) }
                );

                if (imageMessage) {
                    await sock.sendMessage(remoteJid, { image: buffer, caption: imageMessage.caption || '' }, { quoted: msg });
                } else if (videoMessage) {
                    await sock.sendMessage(remoteJid, { video: buffer, caption: videoMessage.caption || '' }, { quoted: msg });
                }
            }
        } catch (error) {
            console.error('Error processing message:', error.message);
        }
    });
}

startBot();
