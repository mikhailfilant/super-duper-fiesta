'use strict';

const { Events } = require('discord.js');
const logger = require('../utils/logger');

/**
 * Fired once the gateway connection is established and the client is ready.
 */
module.exports = {
  name: Events.ClientReady,
  once: true,
  /**
   * @param {import('discord.js').Client} client
   */
  execute(client) {
    logger.info(`Logged in to Discord as ${client.user.tag} (${client.user.id}).`);
    logger.info(`Serving ${client.guilds.cache.size} guild(s).`);
  },
};
