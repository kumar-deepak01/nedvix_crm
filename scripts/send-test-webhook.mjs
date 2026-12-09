#!/usr/bin/env node
import crypto from 'node:crypto';

const appSecret = process.env.APP_SECRET;
const targetUrl = process.env.TARGET_URL;

if (!appSecret || !targetUrl) {
  console.error('Usage: APP_SECRET=... TARGET_URL=... node scripts/send-test-webhook.mjs <phone_number_id> [display_phone_number] [text]');
  process.exit(1);
}

const [, , phoneNumberId, displayPhoneNumber = '15550001234', messageText = 'Hello from send-test-webhook!'] = process.argv;

if (!phoneNumberId) {
  console.error('Error: <phone_number_id> CLI argument is required.');
  process.exit(1);
}

const nowSec = String(Math.floor(Date.now() / 1000));
const payload = {
  object: 'whatsapp_business_account',
  entry: [
    {
      id: '000000000000000',
      changes: [
        {
          field: 'messages',
          value: {
            messaging_product: 'whatsapp',
            metadata: {
              display_phone_number: displayPhoneNumber,
              phone_number_id: phoneNumberId,
            },
            contacts: [
              {
                profile: { name: 'Test Sender' },
                wa_id: '15559990000',
              },
            ],
            messages: [
              {
                from: '15559990000',
                id: `wamid.test.${Date.now()}`,
                timestamp: nowSec,
                type: 'text',
                text: { body: messageText },
              },
            ],
          },
        },
      ],
    },
  ],
};

const rawBody = JSON.stringify(payload);
const sigHex = crypto
  .createHmac('sha256', appSecret)
  .update(rawBody)
  .digest('hex');

const res = await fetch(targetUrl, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'X-Hub-Signature-256': `sha256=${sigHex}`,
  },
  body: rawBody,
});

const responseText = await res.text();
console.log(`Status: ${res.status}`);
console.log(`Response: ${responseText}`);
process.exit(res.ok ? 0 : 1);
