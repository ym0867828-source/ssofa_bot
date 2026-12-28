const {
    default: makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    downloadMediaMessage,
    fetchLatestBaileysVersion
} = require('@whiskeysockets/baileys');
const pino = require('pino');
const express = require('express');

// ضع رقم هاتفك هنا بالصيغة الدولية بدون +
const PHONE_NUMBER = "201030675076"; 

const app = express();
const PORT = process.env.PORT || 8000;
app.get('/', (req, res) => res.send('Bot is running!'));
app.listen(PORT, () => console.log(`Server listening on port ${PORT}`));

async function startBot() {
    const { state, saveCreds } = await useMultiFileAuthState('auth_info');
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
        version,
        logger: pino({ level: 'silent' }),
        printQRInTerminal: false,
        auth: state,
        browser: ["Ubuntu", "Chrome", "20.0.04"]
    });

    if (!sock.authState.creds.registered) {
        setTimeout(async () => {
            try {
                let code = await sock.requestPairingCode(PHONE_NUMBER);
                code = code?.match(/.{1,4}/g)?.join("-") || code;
                console.log(`\nكود الربط الخاص بك هو: ${code}\n`);
            } catch (err) {
                console.error("خطأ في كود الاقتران:", err);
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
            console.log('تم ربط البوت بنجاح وهو يعمل الآن!');
        }
    });

    sock.ev.on('messages.upsert', async ({ messages }) => {
        try {
            const msg = messages[0];
            if (!msg.message) return;

            const remoteJid = msg.key.remoteJid;
            const text = msg.message.conversation || msg.message.extendedTextMessage?.text || "";

            if (text.trim() === '+اظهار') {
                const contextInfo = msg.message.extendedTextMessage?.contextInfo;
                const quotedMsg = contextInfo?.quotedMessage;

                if (!quotedMsg) return;

                // دعم جميع صيغ العرض لمرة واحدة القديمة والجديدة
                const viewOnceContent = 
                    quotedMsg.viewOnceMessageV2Extension?.message ||
                    quotedMsg.viewOnceMessageV2?.message || 
                    quotedMsg.viewOnceMessage?.message || 
                    quotedMsg;

                const imageMessage = viewOnceContent?.imageMessage;
                const videoMessage = viewOnceContent?.videoMessage;

                if (!imageMessage && !videoMessage) {
                    return await sock.sendMessage(remoteJid, { text: 'لم يتم التعرف على الوسائط.' }, { quoted: msg });
                }

                const fakeMsg = {
                    key: {
                        remoteJid: remoteJid,
                        id: contextInfo.stanzaId,
                        participant: contextInfo.participant
                    },
                    message: viewOnceContent
                };

                const buffer = await downloadMediaMessage(
                    fakeMsg,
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
            console.error('خطأ أثناء المعالجة:', error);
        }
    });
}

startBot();
