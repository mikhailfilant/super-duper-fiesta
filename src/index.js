'use strict';

const fs = require('fs');
const path = require('path');
const {
  Client,
  Collection,
  GatewayIntentBits,
  REST,
  Routes,
} = require('discord.js');

const config = require('./config');
const logger = require('./utils/logger');
const robloxService = require('./services/robloxService');

/**
 * Application entry point. Boots the Discord client, loads commands and
 * events, registers slash commands and connects to the gateway.
 */
async function main() {
  // 1. Fail fast on bad configuration.
  config.validateConfig();
  logger.info('Configuration validated.');

  // 2. Verify the Roblox cookie up front (non-fatal — logged as a warning).
  try {
    await robloxService.validateAuth();
  } catch (err) {
    logger.warn(`Roblox authentication check failed at startup: ${err.message}`);
  }

  // 3. Build the client. Only the Guilds intent is required; all user
  //    interaction happens through slash commands, buttons and modals.
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });
  client.commands = new Collection();

  // 4. Load commands.
  const commandsDir = path.join(__dirname, 'commands');
  const commandData = [];
  for (const file of fs.readdirSync(commandsDir).filter((f) => f.endsWith('.js'))) {
    const command = require(path.join(commandsDir, file));
    if (command?.data && command?.execute) {
      client.commands.set(command.data.name, command);
      commandData.push(command.data.toJSON());
      logger.debug(`Loaded command: ${command.data.name}`);
    } else {
      logger.warn(`Skipping command file ${file}: missing "data" or "execute".`);
    }
  }

  // 5. Load events.
  const eventsDir = path.join(__dirname, 'events');
  for (const file of fs.readdirSync(eventsDir).filter((f) => f.endsWith('.js'))) {
    const event = require(path.join(eventsDir, file));
    const handler = (...args) => event.execute(...args, client);
    if (event.once) {
      client.once(event.name, handler);
    } else {
      client.on(event.name, handler);
    }
    logger.debug(`Loaded event: ${event.name}`);
  }

  // 6. Register slash commands (guild-scoped if GUILD_ID is set).
  const rest = new REST({ version: '10' }).setToken(config.DISCORD_TOKEN);
  try {
    if (config.GUILD_ID) {
      await rest.put(
        Routes.applicationGuildCommands(config.DISCORD_CLIENT_ID, config.GUILD_ID),
        { body: commandData },
      );
      logger.info(`Registered ${commandData.length} guild command(s).`);
    } else {
      await rest.put(Routes.applicationCommands(config.DISCORD_CLIENT_ID), { body: commandData });
      logger.info(`Registered ${commandData.length} global command(s).`);
    }
  } catch (err) {
    logger.error('Failed to register slash commands', err);
  }

  // 7. Global safety nets.
  client.on('error', (err) => logger.error('Discord client error', err));
  client.on('shardError', (err) => logger.error('Discord shard error', err));
  process.on('unhandledRejection', (err) => logger.error('Unhandled promise rejection', err));
  process.on('uncaughtException', (err) => logger.error('Uncaught exception', err));

  const shutdown = (signal) => {
    logger.info(`Received ${signal} — shutting down.`);
    client.destroy();
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  // 8. Connect.
  await client.login(config.DISCORD_TOKEN);
}

main().catch((err) => {
  logger.error('Fatal startup error', err);
  process.exit(1);
});
