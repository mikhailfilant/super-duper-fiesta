'use strict';

const {
  SlashCommandBuilder,
  PermissionFlagsBits,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
} = require('discord.js');
const discordService = require('../services/discordService');

/**
 * /setup — posts the ticket panel. The panel must be created inside the
 * configured category so that all resulting tickets stay scoped to it.
 */
module.exports = {
  data: new SlashCommandBuilder()
    .setName('setup')
    .setDescription('Post the purchase-verification ticket panel in this category.')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setDMPermission(false),

  /**
   * @param {import('discord.js').ChatInputCommandInteraction} interaction
   */
  async execute(interaction) {
    if (!discordService.isInConfiguredCategory(interaction.channel)) {
      return interaction.reply({
        embeds: [
          discordService.embed(
            'error',
            'Wrong location',
            'Run `/setup` in a channel inside the configured ticket category.',
          ),
        ],
        flags: MessageFlags.Ephemeral,
      });
    }

    const panel = discordService.embed(
      'primary',
      'Product Verification & Delivery',
      'Purchased a product? Click **Create Ticket** below to verify your ' +
        'order and receive your promo code automatically.',
    );

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('ticket_create')
        .setLabel('Create Ticket')
        .setStyle(ButtonStyle.Primary)
        .setEmoji('🎫'),
    );

    await interaction.channel.send({ embeds: [panel], components: [row] });
    return interaction.reply({
      embeds: [discordService.embed('success', 'Panel posted', 'The ticket panel is now live.')],
      flags: MessageFlags.Ephemeral,
    });
  },
};
