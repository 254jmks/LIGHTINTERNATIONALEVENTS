// improved server using Express, cleaner structure, validation and logging
const express = require('express');
const https = require('https');
const fs = require('fs');
const path = require('path');

// configuration (environment variables with defaults)
const consumerKey    = process.env.MPESA_CONSUMER_KEY || 'your_consumer_key';
const consumerSecret = process.env.MPESA_CONSUMER_SECRET || 'your_consumer_secret';
const shortcode      = process.env.MPESA_SHORTCODE || '174379';
const passkey        = process.env.MPESA_PASSKEY || 'your_passkey';
const callbackUrl    = process.env.CALLBACK_URL || 'https://your.domain/mpesa/callback';

// messaging credentials
const twilioSid      = process.env.TWILIO_SID || '';
const twilioToken    = process.env.TWILIO_AUTH_TOKEN || '';
const twilioFrom     = process.env.TWILIO_FROM || '';
const emailUser      = process.env.EMAIL_USER || '';
const emailPass      = process.env.EMAIL_PASS || '';

// simple in-memory store (replace with DB for persistence)
const pendingPurchases = {};

// --- helper functions -------------------------------------------------------
/** obtain access token from Safaricom sandbox/production */
async function getAccessToken() {
  const creds = Buffer.from(${consumerKey}:).toString('base64');
  const options = {
    hostname: 'sandbox.safaricom.co.ke',
    path: '/oauth/v1/generate?grant_type=client_credentials',
    headers: { Authorization: Basic  }
  };
  return new Promise((resolve, reject) => {
    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          resolve(json.access_token);
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

/** send SMS/email ticket notification if configured */
function sendTicket({ phone, email, event, name, adults = 0, students = 0, amount }) {
  const message = Hello ,\n +
    Your tickets for  have been received. Adults: , Students: . Total KES .;

  if (twilioSid && twilioToken && twilioFrom) {
    try {
      const client = require('twilio')(twilioSid, twilioToken);
      client.messages.create({ body: message, from: twilioFrom, to: phone })
        .then(msg => console.log('SMS sent', msg.sid))
        .catch(err => console.error('SMS error', err));
    } catch (e) {
      console.error('Twilio load failure:', e.message);
    }
  } else {
    console.log('Twilio not configured; skipping SMS');
  }

  if (emailUser && emailPass && email) {
    try {
      const nodemailer = require('nodemailer');
      const transporter = nodemailer.createTransport({
        service: 'gmail',
        auth: { user: emailUser, pass: emailPass }
      });
      transporter.sendMail({ from: emailUser, to: email, subject: Your ticket(s) for , text: message })
        .then(info => console.log('Email sent', info.messageId))
        .catch(err => console.error('Email error', err));
    } catch (e) {
      console.error('Nodemailer failure:', e.message);
    }
  } else {
    console.log('Email not configured or missing recipient; skipping email');
  }
}

// --- express app -----------------------------------------------------------
const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname))); // serve index.html + assets

// health check / root
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

// payment initiation
app.post('/pay', async (req, res) => {
  const { phone, amount, event, name, email, adults = 0, students = 0 } = req.body || {};
  if (!phone || !amount || !event || !name) {
    return res.status(400).json({ error: 'Missing required fields' });
  }

  pendingPurchases[phone] = { phone, amount, event, name, email, adults, students };

  try {
    const token = await getAccessToken();
    const timestamp = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
    const password = Buffer.from(shortcode + passkey + timestamp).toString('base64');
    const postData = JSON.stringify({
      BusinessShortCode: shortcode,
      Password: password,
      Timestamp: timestamp,
      TransactionType: 'CustomerPayBillOnline',
      Amount: amount,
      PartyA: phone,
      PartyB: shortcode,
      PhoneNumber: phone,
      CallBackURL: callbackUrl,
      AccountReference: event,
      TransactionDesc: Ticket for 
    });

    const options = {
      hostname: 'sandbox.safaricom.co.ke',
      path: '/mpesa/stkpush/v1/processrequest',
      method: 'POST',
      headers: { Authorization: Bearer , 'Content-Type': 'application/json' }
    };

    const stkRes = await new Promise((resolve, reject) => {
      const r = https.request(options, resolve);
      r.on('error', reject);
      r.write(postData);
      r.end();
    });

    let responseBody = '';
    for await (const chunk of stkRes) responseBody += chunk;
    if (stkRes.statusCode === 200) {
      res.json(JSON.parse(responseBody));
      try {
        const parsed = JSON.parse(responseBody);
        if (parsed.ResponseCode === '0') {
          sendTicket(pendingPurchases[phone]);
        }
      } catch (e) { console.error('STK parse error', e); }
    } else {
      res.status(500).json({ error: 'Payment request failed', details: responseBody });
    }
  } catch (err) {
    console.error('Payment error', err);
    res.status(500).json({ error: 'Internal error' });
  }
});

// mpesa callback
app.post('/mpesa/callback', (req, res) => {
  console.log('MPESA callback', JSON.stringify(req.body));
  const cb = req.body;
  const resultCode = cb?.Body?.stkCallback?.ResultCode;
  const items = cb?.Body?.stkCallback?.CallbackMetadata?.Item || [];
  const phoneMeta = items.find(i => i.Name === 'PhoneNumber');
  const phoneNum = phoneMeta && phoneMeta.Value;
  if (resultCode === 0 && phoneNum && pendingPurchases[phoneNum]) {
    sendTicket(pendingPurchases[phoneNum]);
    delete pendingPurchases[phoneNum];
  }
  res.send('OK');
});

// catch-all
app.use((req, res) => res.status(404).send('Not found'));

const port = process.env.PORT || 3000;
app.listen(port, () => console.log(Server running on port ));
