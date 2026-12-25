// Validates Telegram Mini App initData (https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app)
'use strict';
const crypto = require('crypto');

const MAX_AGE_SEC = 24 * 60 * 60;

function validateInitData(initData, botToken, nowSec = Math.floor(Date.now() / 1000)) {
  if (!initData || !botToken) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return null;
  params.delete('hash');

  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');

  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const expected = crypto.createHmac('sha256', secret).update(dataCheckString).digest('hex');

  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(hash, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  const authDate = Number(params.get('auth_date'));
  if (!authDate || nowSec - authDate > MAX_AGE_SEC) return null;

  try {
    const u = JSON.parse(params.get('user'));
    return {
      id: 'tg' + u.id,
      name: [u.first_name, u.last_name].filter(Boolean).join(' ') || u.username || 'Гравець',
      photo: cleanPhoto(u.photo_url),
    };
  } catch {
    return null;
  }
}

// the profile picture URL is part of the signed initData; keep only plain https links of sane length
function cleanPhoto(url) {
  if (typeof url !== 'string' || url.length > 300 || !/^https:\/\/[^\s"'<>()\\]+$/.test(url)) return null;
  return url;
}

module.exports = { validateInitData, cleanPhoto };
