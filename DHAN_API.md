# Dhan Token API: guide for admins and team members

> **Status: not live yet.** The API and admin page are built but not deployed.

Your project no longer needs someone to send it a new Dhan token every day. The ProfNITT backend generates one each morning, and your project fetches it with an API key.

## How it works
1. At about 07:00 IST the backend logs in to Dhan and generates a new 24-hour token. It checks again at about 07:30 in case the first run failed.
2. The token is stored encrypted in our database.
3. Your project calls our API with its own API key and receives the current token.
4. Your project uses that token to call Dhan directly.

| | Dhan token | ProfNITT API key |
|---|---|---|
| Used for | Calling Dhan | Getting the Dhan token from us |
| Changes | Every day, automatically | Only when an admin revokes or replaces it |
| Where it lives | In your program's memory | In your project's `.env` |

## For team members

### 1. Get an API key
Ask an admin for a key and tell them the project name. Use a separate key for each project. The key starts with `pn_dhan_` and is shown to the admin only once, so save it straight away.

### 2. Add it to your project's `.env`
```
PROFNITT_API_KEY=pn_dhan_your_key_here
PROFNITT_TOKEN_URL=https://tools-website-m58b.vercel.app/api/dhan/token
```
Make sure `.env` is in `.gitignore`.

### 3. Test it
```bash
curl -H "x-api-key: pn_dhan_your_key_here" https://tools-website-m58b.vercel.app/api/dhan/token
```
```json
{
  "clientId": "1000000001",
  "accessToken": "eyJ0eXAi...",
  "expiresAt": "2026-12-15T01:30:00.000Z"
}
```
`expiresAt` is in UTC. Add 5 hours 30 minutes for IST.

### 4. Use it in your code
Both examples keep the token in memory and fetch a new one when it expires or Dhan rejects it. Call `dhan_get` / `dhanGet` wherever you need Dhan data.

**Python** (`pip install requests python-dotenv`)
```python
import os
import time
from datetime import datetime

import requests
from dotenv import load_dotenv

load_dotenv()
_cache = {"data": None, "expires": 0}


def get_dhan_token(force=False):
    if not force and _cache["data"] and time.time() < _cache["expires"] - 60:
        return _cache["data"]

    for _ in range(3):
        res = requests.get(
            os.environ["PROFNITT_TOKEN_URL"],
            headers={"x-api-key": os.environ["PROFNITT_API_KEY"]},
            timeout=30,
        )
        if res.status_code != 503:
            break
        time.sleep(min(int(res.headers.get("Retry-After", 5)), 30))
    res.raise_for_status()

    data = res.json()
    expires = datetime.fromisoformat(data["expiresAt"].replace("Z", "+00:00"))
    _cache.update(data=data, expires=expires.timestamp())
    return data


def dhan_get(path):
    for force in (False, True):
        token = get_dhan_token(force)["accessToken"]
        res = requests.get(
            f"https://api.dhan.co/v2{path}",
            headers={"access-token": token, "Accept": "application/json"},
            timeout=15,
        )
        if res.status_code != 401:
            break
    res.raise_for_status()
    return res.json()


print(dhan_get("/profile"))
```

**Node.js** (20.6 or later; save as `dhan.mjs` and run `node --env-file=.env dhan.mjs`)
```js
let cache = null;
const sleep = (seconds) => new Promise((r) => setTimeout(r, seconds * 1000));

async function getDhanToken(force = false) {
  if (!force && cache && Date.now() < Date.parse(cache.expiresAt) - 60_000) return cache;

  let res;
  for (let i = 0; i < 3; i++) {
    res = await fetch(process.env.PROFNITT_TOKEN_URL, {
      headers: { 'x-api-key': process.env.PROFNITT_API_KEY },
    });
    if (res.status !== 503) break;
    await sleep(Math.min(Number(res.headers.get('retry-after')) || 5, 30));
  }
  if (!res.ok) throw new Error(`Token API returned ${res.status}`);

  cache = await res.json();
  return cache;
}

async function dhanGet(path) {
  let res;
  for (const force of [false, true]) {
    const { accessToken } = await getDhanToken(force);
    res = await fetch(`https://api.dhan.co/v2${path}`, {
      headers: { 'access-token': accessToken, Accept: 'application/json' },
    });
    if (res.status !== 401) break;
  }
  if (!res.ok) throw new Error(`Dhan returned ${res.status}`);
  return res.json();
}

console.log(await dhanGet('/profile'));
```

**Using a Dhan SDK or live feed?** Pass it `clientId` and `accessToken` from the token function. If your program runs overnight, recreate the client or reconnect the feed with a new token after 07:30 IST, and whenever Dhan reports an authentication error.

### Rules
- Don't generate a Dhan token yourself on Dhan Web. It may stop the shared token working for everyone.
- Don't put the API key or the Dhan token in git, screenshots, group chats or browser code. If you are building a website, call the API from its server.
- Don't share your key. Ask for another one.
- Don't save the Dhan token in `.env` or a file. Fetch it.
- If a key leaks, tell an admin immediately. The token gives access to the real Dhan account.
- Placing orders also needs a static IP whitelisted with Dhan. This API doesn't change that.

### Troubleshooting
| What you see | Meaning | What to do |
|---|---|---|
| `401` from our API | Key is missing, wrong or revoked | Check the `x-api-key` header and `.env`, then ask an admin |
| `503` from our API | A token is being generated, or generation failed | Wait for the `Retry-After` seconds. If it continues, tell an admin |
| `401` from Dhan | The token was replaced or expired | Fetch again. If the new one also fails, ask an admin to click **Refresh now** |
| Dhan rejects only your orders | Often the static IP rule | Check the IP whitelist with an admin |

## For admins

### One-time setup
1. The Dhan account owner opens Dhan Web → DhanHQ Trading APIs → **Setup TOTP** and confirms the OTP. Copy the text secret as well as scanning the QR code, then enter the first code to finish.
2. Generate two random values by running this twice: `openssl rand -hex 32`
3. In the **backend** project on Vercel, open Settings → Environment Variables and add these for **Production only**:

| Variable | Value |
|---|---|
| `DHAN_CLIENT_ID` | Dhan client ID |
| `DHAN_PIN` | Dhan login PIN |
| `DHAN_TOTP_SECRET` | Text secret from step 1, not the 6-digit code |
| `DHAN_TOKEN_ENC_KEY` | First random value |
| `CRON_SECRET` | Second random value |

4. From `backend/`, with the production database URL in `.env`, run `node scripts/init-db.js`.
5. Deploy to production. Changes to environment variables only take effect after a new deployment.
6. Open Admin CMS → **Dhan API** and click **Refresh now**. The status should show a token valid for about 24 hours.

Enter the PIN and TOTP secret only in Vercel. Never send them to team members.

### Give someone access
1. Open Admin CMS → **Dhan API** → **Issue key**.
2. Name it after the person and project, for example `Asha - options scanner`.
3. Copy the key and send it privately. It can't be shown again; if it's lost, revoke it and issue another.

### Remove access
Click **Revoke** next to the key. It stops working immediately and other members aren't affected. A token that person already fetched may still work, so if the key leaked or you don't trust the holder, also click **Refresh now** and check that the old token is rejected. If it still works, treat it as live until it expires.

### Day to day
Normally there is nothing to do. The Dhan API page shows the token expiry, the last refresh, the last error, and when each key was last used.

Avoid **Refresh now** during market hours unless the token is broken, because running projects may have to fetch again.

### If generation fails
| Cause | Fix |
|---|---|
| Dhan PIN changed | Update `DHAN_PIN`, redeploy, click **Refresh now** |
| TOTP was set up again | Update `DHAN_TOTP_SECRET`, redeploy, click **Refresh now** |
| Dhan is down | Wait, then click **Refresh now** |
| Someone generated a token by hand | Click **Refresh now** |
| Scheduled run is missing | Check `CRON_SECRET` and the schedule in Vercel. The next project request still generates a token |

After 3 failures in a row the backend stops retrying on project requests, so it doesn't keep sending a wrong PIN. The morning schedule and **Refresh now** still work.

**Emergency fallback:** the account owner can generate a token on Dhan Web and share it privately, as before. Click **Refresh now** once the problem is fixed.
