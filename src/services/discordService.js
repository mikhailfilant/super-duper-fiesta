'use strict';

const {
  ChannelType,
  PermissionFlagsBits,
  EmbedBuilder,
} = require('discord.js');
const config = require('../config');
const logger = require('../utils/logger');

/**
 * Discord-side helpers: category scoping, ticket channels, embeds, roles.
 */

const COLORS = {
  primary: 0x5865f2,
  success: 0x57f287,
  warning: 0xfee75c,
  error: 0xed4245,
};

/**
 * True only if the channel lives directly inside the configured category.
 * Every privileged interaction is gated on this check.
 * @param {import('discord.js').GuildChannel|null|undefined} channel
 * @returns {boolean}
 */
function isInConfiguredCategory(channel) {
  if (!channel) return false;
  if (channel.type === ChannelType.GuildCategory) {
    return channel.id === config.CATEGORY_ID;
  }
  return channel.parentId === config.CATEGORY_ID;
}

/**
 * Build a styled embed.
 * @param {('primary'|'success'|'warning'|'error')} kind
 * @param {string} title
 * @param {string} description
 * @returns {EmbedBuilder}
 */
function embed(kind, title, description) {
  return new EmbedBuilder()
    .setColor(COLORS[kind] ?? COLORS.primary)
    .setTitle(title)
    .setDescription(description)
    .setTimestamp();
}

/**
 * Create a private ticket channel inside the configured category.
 * @param {import('discord.js').Guild} guild
 * @param {import('discord.js').User} user
 * @returns {Promise<import('discord.js').TextChannel>}
 */
async function createTicketChannel(guild, user) {
  const safeName = user.username.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 20) || 'user';

  const channel = await guild.channels.create({
    name: `ticket-${safeName}`,
    type: ChannelType.GuildText,
    parent: config.CATEGORY_ID,
    permissionOverwrites: [
      {
        id: guild.roles.everyone.id,
        deny: [PermissionFlagsBits.ViewChannel],
      },
      {
        id: user.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
        ],
      },
      {
        id: guild.members.me.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.ManageChannels,
        ],
      },
    ],
  });

  logger.info(`Created ticket channel #${channel.name} (${channel.id}) for ${user.tag}.`);
  return channel;
}

/**
 * Grant a Discord role to a member. Failures are logged but not thrown,
 * so a role misconfiguration never blocks product delivery.
 * @param {import('discord.js').GuildMember} member
 * @param {string} roleId
 * @returns {Promise<boolean>} whether the role was assigned
 */
async function assignRole(member, roleId) {
  if (!roleId) return false;
  try {
    const role = member.guild.roles.cache.get(roleId)
      || (await member.guild.roles.fetch(roleId).catch(() => null));
    if (!role) {
      logger.warn(`Role ${roleId} not found in guild ${member.guild.id}.`);
      return false;
    }
    const me = member.guild.members.me;
    if (!me.permissions.has(PermissionFlagsBits.ManageRoles) || role.position >= me.roles.highest.position) {
      logger.warn(`Cannot assign role ${role.name}: bot lacks permission or role hierarchy is too high.`);
      return false;
    }
    await member.roles.add(role, 'SellAuth purchase verified');
    logger.info(`Assigned role ${role.name} to ${member.user.tag}.`);
    return true;
  } catch (err) {
    logger.error(`Failed to assign role ${roleId} to ${member.user.tag}`, err);
    return false;
  }
}

module.exports = {
  COLORS,
  isInConfiguredCategory,
  embed,
  createTicketChannel,
  assignRole,
};
