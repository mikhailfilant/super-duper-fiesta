# SellAuth × Roblox Discord Delivery Bot

A production-ready Discord bot that verifies SellAuth purchases and automates
Roblox product delivery — promo-code issuance, price changes, sale-location
updates and Discord role assignment — all scoped to a single ticket category.

## What it does

1. A staff member runs `/setup` inside the configured category to post a
   ticket panel.
2. A buyer clicks **Create Ticket** → a private channel is opened in the
   category.
3. The buyer clicks **Verify Purchase** and submits an **Invoice ID** *or* the
   **email** used at checkout.
4. The bot verifies the invoice with the **SellAuth API** (must be
   `completed`) and matches a configured product.
5. For the matched product, the bot uses the **Roblox API** to:
   - set the linked Game Pass / Developer Product price to **1 Robux**;
   - (optional) restrict the linked asset's sale location — disable
     "Sell in Marketplace", enable "Sell in Experiences" for experience
     `15108736400`.
6. The bot issues one of **30 predefined promo codes** for that product and
   marks it used (persisted, never reissued).
7. The bot assigns the configured **Discord role** to the buyer.
8. When the buyer clicks **I Have Redeemed**, the bot **restores the price**
   to mirror the live price of a configured mirror product.

Every privileged interaction is rejected unless
`interaction.channel.parentId === CATEGORY_ID`.

## Requirements

- **Node.js 18+** (latest LTS recommended)
- A Discord application/bot
- A SellAuth account with an API key
- A Roblox account that owns the products, and its `.ROBLOSECURITY` cookie

## Install

```bash
npm install
```

This installs the only three runtime dependencies:

| Package      | Purpose                          |
| ------------ | -------------------------------- |
| `discord.js` | Discord gateway + REST           |
| `axios`      | HTTP client for SellAuth/Roblox  |
| `dotenv`     | Loads `.env`                     |

## Configure

### 1. Environment variables

Copy the template and fill it in:

```bash
cp .env.example .env
```

| Variable             | Description                                              |
| -------------------- | -------------------------------------------------------- |
| `DISCORD_TOKEN`      | Bot token                                                |
| `DISCORD_CLIENT_ID`  | Application (client) ID                                  |
| `GUILD_ID`           | Server ID (guild commands register instantly)            |
| `CATEGORY_ID`        | Category the bot is allowed to operate inside            |
| `SELLAUTH_API_KEY`   | SellAuth API key                                         |
| `SELLAUTH_SHOP_ID`   | SellAuth numeric shop ID                                 |
| `ROBLOX_COOKIE`      | Full `.ROBLOSECURITY` cookie value                       |
| `EXPERIENCE_ID`      | Experience products are sellable in (default `15108736400`) |
| `LOG_LEVEL`          | `error` \| `warn` \| `info` \| `debug`                   |

Secrets are **never logged** — the logger redacts known token values.

### 2. Product mapping

Edit the `products` map in [`src/config.js`](src/config.js). Each key is a
**SellAuth product ID**; the value links it to Roblox and Discord:

```js
products: {
  '12345': {                       // SellAuth product ID
    robloxProductType: 'gamepass', // 'gamepass' | 'developerProduct'
    robloxProductId: '987654321',
    universeId: null,              // required only for developerProduct
    saleAssetId: null,             // optional avatar asset for sale-location
    mirrorProductType: 'gamepass',
    mirrorProductId: '111222333',  // price is restored to mirror this
    mirrorUniverseId: null,
    roleId: 'DISCORD_ROLE_ID',
    promoCodes: ['CODE-0001', /* ...30 codes... */],
  },
},
```

Promo-code usage is persisted in `data/store.json`, so codes survive restarts
and are never reissued.

### 3. Discord bot setup

- Invite the bot with the `bot` and `applications.commands` scopes.
- Grant it: **Manage Channels**, **Manage Roles**, **Send Messages**,
  **View Channels**.
- The bot's highest role must sit **above** any role it assigns.

## Run

```bash
# (optional) register slash commands separately
npm run deploy-commands

# start the bot (also registers commands on boot)
npm start
```

Then, in a channel inside your category, run `/setup`.

## Deploy

### PM2 (recommended)

```bash
npm install -g pm2
pm2 start src/index.js --name sellauth-roblox-bot
pm2 save
pm2 startup
```

### systemd

```ini
# /etc/systemd/system/sellauth-roblox-bot.service
[Unit]
Description=SellAuth Roblox Discord Bot
After=network.target

[Service]
WorkingDirectory=/opt/sellauth-roblox-bot
ExecStart=/usr/bin/node src/index.js
Restart=always
EnvironmentFile=/opt/sellauth-roblox-bot/.env

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl enable --now sellauth-roblox-bot
```

Back up `data/store.json` — it holds promo-code usage and processed invoices.

## Security notes

- All secrets come from `.env`; `.env` and `data/store.json` are git-ignored.
- Tokens/cookies are scrubbed from every log line.
- Each invoice is reserved in the store **before** delivery and locked with an
  in-process mutex — duplicate or concurrent claims are rejected.
- Promo codes are claimed under the same lock and only consumed on full
  success; a failed delivery is marked `failed` and may be retried.
- Only the original buyer can trigger the price-restore step.

## Roblox API limitations (read this)

Roblox does **not** publish stable, officially supported endpoints for every
operation this bot performs. The endpoints in
[`src/services/robloxService.js`](src/services/robloxService.js) reflect the
behaviour of the Roblox creator web app at time of writing:

- **Authentication** uses the `.ROBLOSECURITY` cookie. Cookies expire and are
  invalidated on IP/location changes or password resets — expect to refresh
  `ROBLOX_COOKIE` periodically. The bot validates it on startup and logs a
  warning if it fails.
- **`X-CSRF-TOKEN`** is fetched automatically and refreshed on `403`.
- **Game Pass / Developer Product price** updates use the
  `apis.roblox.com` configuration endpoints. These are unofficial and may
  change; if Roblox alters them, update the URLs in `robloxService.js`.
- **Sale location** ("Sell in Marketplace" / "Sell in Experiences") applies to
  avatar/UGC assets via `itemconfiguration.roblox.com`. This is the least
  stable endpoint and is only called when a product defines `saleAssetId`.
  Depending on the asset, the experience identifier may need to be a
  **universe ID** rather than a place ID — the request sends both fields.
- **Rate limits**: Roblox returns `429` under load. The client backs off and
  retries automatically (up to 3 attempts).
- Automating account actions via cookie is outside Roblox's official Open
  Cloud program. Use an account you control and review Roblox's Terms of Use.

## Project structure

```
src/
  commands/
    setup.js              /setup slash command
  events/
    ready.js              gateway-ready logging
    interactionCreate.js  command/button/modal router
  services/
    discordService.js     category scoping, ticket channels, embeds, roles
    sellauthService.js    SellAuth invoice lookup
    robloxService.js      Roblox auth, pricing, sale-location
    promoService.js       promo-code assignment
    orderService.js       end-to-end verification & redemption orchestration
  utils/
    logger.js             redacting, level-filtered logger
    db.js                 atomic JSON persistence
    lock.js               in-process keyed mutex
  config.js               env + product configuration
  index.js                entry point
  deploy-commands.js       standalone command registration
data/
  store.json              persisted state (auto-created)
.env.example
package.json
```
