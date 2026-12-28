const {
    default: makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    downloadMediaMessage,
    fetchLatestBaileysVersion
} = require('@whiskeysockets/baileys');
const pino = require('pino');
const express = require('express');

// 1. ضع رقم هاتفك هنا بالصيغة الدولية بدون علامة + (مثال لمصر: 201012345678)
const PHONE_NUMBER = "201030675076"; 

// 2. سيرفر ويب بسيط لإبقاء البوت نشطاً 24 ساعة على الاستضافات (Koyeb / Render)
const app = express();
const PORT = process.env.PORT || 8000;
app.get('/', (req, res) => res.send('Bot is running 24/7!'));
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

    // توليد كود الاقتران (Pairing Code) إذا لم يكن البوت مسجلاً من قبل
    if (!sock.authState.creds.registered) {
        setTimeout(async () => {
            try {
                let code = await sock.requestPairingCode(PHONE_NUMBER);
                code = code?.match(/.{1,4}/g)?.join("-") || code;
                console.log(`\n========================================`);
                console.log(`كود الربط الخاص بك هو: ${code}`);
                console.log(`========================================\n`);
            } catch (err) {
                console.error("حدث خطأ أثناء طلب كود الاقتران:", err);
            }
        }, 3000);
    }

    sock.ev.on('creds.update', saveCreds);

    // مراقبة حالة الاتصال وإعادة الاتصال تلقائياً
    sock.ev.on('connection.update', (update) => {
        const { connection, lastDisconnect } = update;
        if (connection === 'close') {
            const shouldReconnect = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
            console.log('انقطع الاتصال، جاري إعادة المحاولة...', shouldReconnect);
            if (shouldReconnect) startBot();
        } else if (connection === 'open') {
            console.log('تم ربط البوت بنجاح وهو يعمل الآن!');
        }
    });

    // استقبال الرسائل ومعالجة أمر (+اظهار)
    sock.ev.on('messages.upsert', async ({ messages }) => {
        try {
            const msg = messages[0];
            if (!msg.message) return;

            const remoteJid = msg.key.remoteJid;
            // قراءة نص الرسالة سواء كانت عادية أو رداً على رسالة
            const text = msg.message.conversation || msg.message.extendedTextMessage?.text || "";

            // التحقق من كتابة كلمة +اظهار
            if (text.trim() === '+اظهار') {
                const contextInfo = msg.message.extendedTextMessage?.contextInfo;
                const quotedMsg = contextInfo?.quotedMessage;

                if (!quotedMsg) {
                    return await sock.sendMessage(remoteJid, { text: 'يرجى عمل رد (Reply) على رسالة العرض لمرة واحدة مع كتابة +اظهار' }, { quoted: msg });
                }

                // استخراج محتوى رسالة العرض لمرة واحدة (سواء صورة أو فيديو)
                const viewOnceContent = quotedMsg.viewOnceMessageV2?.message || quotedMsg.viewOnceMessage?.message || quotedMsg;
                const imageMessage = viewOnceContent?.imageMessage;
                const videoMessage = viewOnceContent?.videoMessage;

                if (!imageMessage && !videoMessage) {
                    return await sock.sendMessage(remoteJid, { text: 'الرسالة المحددة ليست صورة أو فيديو للعرض لمرة واحدة.' }, { quoted: msg });
                }

                // تجهيز كائن الرسالة لتحميل الوسائط
                const fakeMsg = {
                    key: {
                        remoteJid: remoteJid,
                        id: contextInfo.stanzaId,
                        participant: contextInfo.participant
                    },
                    message: viewOnceContent
                };

                // تحميل الصورة أو الفيديو وفك التشفير
                const buffer = await downloadMediaMessage(
                    fakeMsg,
                    'buffer',
                    {},
                    { logger: pino({ level: 'silent' }) }
                );

                // إعادة إرسالها في نفس المحادثة كرسالة عادية
                if (imageMessage) {
                    await sock.sendMessage(remoteJid, {
                        image: buffer,
                        caption: imageMessage.caption || ''
                    }, { quoted: msg });
                } else if (videoMessage) {
                    await sock.sendMessage(remoteJid, {
                        video: buffer,
                        caption: videoMessage.caption || ''
                    }, { quoted: msg });
                }
            }
        } catch (error) {
            console.error('خطأ أثناء معالجة الرسالة:', error);
        }
    });
}

startBot();
