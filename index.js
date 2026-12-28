import makeWASocket, {
  useMultiFileAuthState,
  downloadContentFromMessage,
  DisconnectReason,
  fetchLatestBaileysVersion,
} from '@whiskeysockets/baileys';
import pino from 'pino';

const PHONE_NUMBER = '201030675076';
const OWNER_JID = `${PHONE_NUMBER}@s.whatsapp.net`;
const SIGNATURE = 'made by ssofa';

const sessions = new Map();
const botSentIds = new Set();
const messageStore = new Map();
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
let pairingRequested = false;
let sock;

function withFooter(text) {
  return `${text}\n\n${SIGNATURE}`;
}

function getSenderJid(msg) {
  if (msg.key.fromMe) return OWNER_JID;
  return msg.key.participant || msg.key.remoteJid;
}

function saveMessage(m) {
  const id = m?.key?.id;
  if (!id || !m?.message) return;
  messageStore.set(id, m);
  if (messageStore.size > 1000) {
    const firstKey = messageStore.keys().next().value;
    messageStore.delete(firstKey);
  }
}

function unwrapMessage(m) {
  let cur = m;
  for (let i = 0; i < 6 && cur; i++) {
    cur =
      cur.ephemeralMessage?.message ||
      cur.viewOnceMessageV2Extension?.message ||
      cur.viewOnceMessageV2?.message ||
      cur.viewOnceMessage?.message ||
      cur.documentWithCaptionMessage?.message ||
      cur.associatedChildMessage?.message ||
      cur;
  }
  return cur;
}

async function sendTracked(jid, content, options = {}) {
  const sent = await sock.sendMessage(jid, content, options);
  if (sent?.key?.id) {
    botSentIds.add(sent.key.id);
    if (botSentIds.size > 500) {
      const firstKey = botSentIds.values().next().value;
      botSentIds.delete(firstKey);
    }
  }
  return sent;
}

process.on('unhandledRejection', (err) => {
  console.error('Unhandled Rejection:', err?.message || err);
});

process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception:', err?.message || err);
});

async function startBot() {
  const { state, saveCreds } = await useMultiFileAuthState('./auth');
  const { version } = await fetchLatestBaileysVersion();

  sock = makeWASocket({
    version,
    auth: state,
    logger: pino({ level: 'silent' }),
    browser: ['Ubuntu', 'Chrome', '20.0.04'],
    getMessage: async (key) => {
      const cached = key?.id ? messageStore.get(key.id) : null;
      return cached?.message || undefined;
    },
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async ({ connection, lastDisconnect }) => {
    if (connection === 'connecting' && !sock.authState.creds.registered && !pairingRequested) {
      pairingRequested = true;
      setTimeout(async () => {
        try {
          const code = await sock.requestPairingCode(PHONE_NUMBER);
          const formatted = code?.match(/.{1,4}/g)?.join('-') || code;
          console.log(`\nكود الربط للرقم ${PHONE_NUMBER}: ${formatted}\n`);
        } catch (err) {
          pairingRequested = false;
          console.error('فشل طلب كود الربط:', err?.message || err);
        }
      }, 2500);
    }

    if (connection === 'open') {
      pairingRequested = false;
      console.log('تم ربط البوت بنجاح (مسموح لرقمك فقط).');
    }

    if (connection === 'close') {
      pairingRequested = false;
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      if (statusCode !== DisconnectReason.loggedOut) {
        setTimeout(() => startBot(), 2500);
      } else {
        console.log('تم تسجيل الخروج. احذف مجلد auth وأعد التشغيل.');
      }
    }
  });

  sock.ev.on('messages.upsert', async ({ messages }) => {
    try {
      const msg = messages[0];
      if (!msg?.message || !msg.key?.id) return;

      saveMessage(msg);

      if (botSentIds.has(msg.key.id)) return;

      const senderJid = getSenderJid(msg);
      if (senderJid !== OWNER_JID) return;

      const jid = msg.key.remoteJid;
      const text = (
        msg.message.conversation ||
        msg.message.extendedTextMessage?.text ||
        ''
      ).trim();

      if (sessions.has(jid)) {
        const stateObj = sessions.get(jid);
        if (stateObj.step === 'text') {
          if (!text) {
            await sendTracked(
              jid,
              { text: withFooter('اكتب النص الأول (مش فاضي).') },
              { quoted: msg }
            );
            return;
          }
          stateObj.payload = text;
          stateObj.step = 'count';
          await sendTracked(jid, { text: withFooter('أدخل العدد:') }, { quoted: msg });
          return;
        }
        if (stateObj.step === 'count') {
          const parsed = parseInt(text, 10);
          if (Number.isNaN(parsed) || parsed <= 0) {
            await sendTracked(
              jid,
              { text: withFooter('اكتب رقم صحيح أكبر من 0.') },
              { quoted: msg }
            );
            return;
          }
          const count = Math.min(parsed, 100);
          sessions.delete(jid);
          for (let i = 0; i < count; i++) {
            await sendTracked(jid, { text: stateObj.payload });
            await delay(450);
          }
          await sendTracked(jid, { text: SIGNATURE });
          return;
        }
      }

      if (text === '.إرسال' || text === '.ارسال') {
        sessions.set(jid, { step: 'text' });
        await sendTracked(
          jid,
          { text: withFooter('أدخل الرسالة التي تريد إرسالها:') },
          { quoted: msg }
        );
        return;
      }

      if (text === '.كشف') {
        const ctx = msg.message.extendedTextMessage?.contextInfo;
        const quotedId = ctx?.stanzaId;
        const cachedMsg = quotedId ? messageStore.get(quotedId) : null;
        const quoted = cachedMsg?.message || ctx?.quotedMessage;

        if (!quoted) {
          await sendTracked(
            jid,
            { text: withFooter('اعمل Reply على صورة أو فيديو أو ريكورد الأول.') },
            { quoted: msg }
          );
          return;
        }

        const unwrapped = unwrapMessage(quoted);
        const mediaType = unwrapped?.imageMessage
          ? 'image'
          : unwrapped?.videoMessage
          ? 'video'
          : unwrapped?.audioMessage
          ? 'audio'
          : null;

        if (!mediaType) {
          await sendTracked(
            jid,
            { text: withFooter('الرسالة دي مش صورة أو فيديو أو ريكورد.') },
            { quoted: msg }
          );
          return;
        }

        const mediaObj = unwrapped[`${mediaType}Message`];
        if (!mediaObj?.mediaKey || (!mediaObj?.directPath && !mediaObj?.url)) {
          await sendTracked(
            jid,
            { text: withFooter('مفاتيح الميديا ناقصة أو منتهية، مش هينفع تتفك.') },
            { quoted: msg }
          );
          return;
        }

        try {
          const stream = await downloadContentFromMessage(mediaObj, mediaType);
          const chunks = [];
          for await (const chunk of stream) chunks.push(chunk);
          const buffer = Buffer.concat(chunks);

          if (!buffer.length) throw new Error('Empty media buffer');

          if (mediaType === 'image') {
            await sendTracked(jid, { image: buffer, caption: SIGNATURE });
          } else if (mediaType === 'video') {
            await sendTracked(jid, { video: buffer, caption: SIGNATURE });
          } else if (mediaType === 'audio') {
            await sendTracked(jid, { audio: buffer, ptt: Boolean(mediaObj.ptt) });
            await sendTracked(jid, { text: SIGNATURE });
          }
        } catch (err) {
          console.error('Reveal error:', err?.message || err);
          await sendTracked(
            jid,
            { text: withFooter('تعذر تحميل/فك الميديا دي.') },
            { quoted: msg }
          );
        }
      }
    } catch (err) {
      console.error('Message handler error:', err?.message || err);
    }
  });
}

startBot();
