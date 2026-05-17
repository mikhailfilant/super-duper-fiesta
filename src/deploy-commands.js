'use strict';

const fs = require('fs');
const path = require('path');
const { REST, Routes } = require('discord.js');
const config = require('./config');
const logger = require('./utils/logger');

/**
 * Standalone slash-command deployment script.
 *
 * Usage:  npm run deploy-commands
 *
 * Registers guild-scoped commands when GUILD_ID is set (instant), otherwise
 * registers them globally (can take up to an hour to propagate).
 */
async function deploy() {
  const commands = [];
  const commandsDir = path.join(__dirname, 'commands');

  for (const file of fs.readdirSync(commandsDir).filter((f) => f.endsWith('.js'))) {
    const command = require(path.join(commandsDir, file));
    if (command?.data && command?.execute) {
      commands.push(command.data.toJSON());
    } else {
      logger.warn(`Skipping ${file}: missing "data" or "execute" export.`);
    }
  }

  const rest = new REST({ version: '10' }).setToken(config.DISCORD_TOKEN);

  if (config.GUILD_ID) {
    await rest.put(Routes.applicationGuildCommands(config.DISCORD_CLIENT_ID, config.GUILD_ID), {
      body: commands,
    });
    logger.info(`Registered ${commands.length} guild command(s) to guild ${config.GUILD_ID}.`);
  } else {
    await rest.put(Routes.applicationCommands(config.DISCORD_CLIENT_ID), { body: commands });
    logger.info(`Registered ${commands.length} global command(s).`);
  }
}

deploy().catch((err) => {
  logger.error('Command deployment failed', err);
  process.exit(1);
});
