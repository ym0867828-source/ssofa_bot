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
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
let pairingRequested = false;

function withFooter(text) {
  return `${text}\n\n${SIGNATURE}`;
}

function getSenderJid(msg) {
  if (msg.key.fromMe) return OWNER_JID;
  return msg.key.participant || msg.key.remoteJid;
}

let sock;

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

async function startBot() {
  const { state, saveCreds } = await useMultiFileAuthState('./auth');
  const { version } = await fetchLatestBaileysVersion();

  sock = makeWASocket({
    version,
    auth: state,
    logger: pino({ level: 'silent' }),
    browser: ['Ubuntu', 'Chrome', '20.0.04'],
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
        startBot();
      } else {
        console.log('تم تسجيل الخروج. احذف مجلد auth وأعد التشغيل.');
      }
    }
  });

  sock.ev.on('messages.upsert', async ({ messages }) => {
    const msg = messages[0];
    if (!msg?.message || !msg.key?.id) return;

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
        stateObj.payload = text;
        stateObj.step = 'count';
        await sendTracked(jid, { text: withFooter('أدخل العدد:') }, { quoted: msg });
        return;
      }
      if (stateObj.step === 'count') {
        const count = Math.min(Math.max(parseInt(text, 10) || 0, 0), 100);
        sessions.delete(jid);
        for (let i = 0; i < count; i++) {
          await sendTracked(jid, { text: stateObj.payload });
          await delay(450);
        }
        if (count > 0) {
          await sendTracked(jid, { text: SIGNATURE });
        }
        return;
      }
    }

    if (text === '.إرسال') {
      sessions.set(jid, { step: 'text' });
      await sendTracked(
        jid,
        { text: withFooter('أدخل الرسالة التي تريد إرسالها:') },
        { quoted: msg }
      );
      return;
    }

    if (text === '.كشف') {
      const quoted = msg.message.extendedTextMessage?.contextInfo?.quotedMessage;
      if (!quoted) return;

      const unwrapped =
        quoted.viewOnceMessageV2?.message ||
        quoted.viewOnceMessage?.message ||
        quoted;

      const mediaType = unwrapped.imageMessage
        ? 'image'
        : unwrapped.videoMessage
        ? 'video'
        : unwrapped.audioMessage
        ? 'audio'
        : null;

      if (!mediaType) return;

      const mediaObj = unwrapped[`${mediaType}Message`];
      const stream = await downloadContentFromMessage(mediaObj, mediaType);
      const chunks = [];
      for await (const chunk of stream) chunks.push(chunk);
      const buffer = Buffer.concat(chunks);

      if (mediaType === 'image') {
        await sendTracked(jid, { image: buffer, caption: SIGNATURE });
      }
      if (mediaType === 'video') {
        await sendTracked(jid, { video: buffer, caption: SIGNATURE });
      }
      if (mediaType === 'audio') {
        await sendTracked(jid, { audio: buffer, ptt: mediaObj.ptt });
        await sendTracked(jid, { text: SIGNATURE });
      }
    }
  });
}

startBot();
