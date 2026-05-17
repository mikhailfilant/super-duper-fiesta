'use strict';

const {
  Events,
  MessageFlags,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const config = require('../config');
const logger = require('../utils/logger');
const db = require('../utils/db');
const discordService = require('../services/discordService');
const orderService = require('../services/orderService');

/**
 * Central interaction router: slash commands, buttons and modal submissions.
 */

const EPHEMERAL = MessageFlags.Ephemeral;

/**
 * Reject any interaction that is not inside the configured category.
 * @param {import('discord.js').Interaction} interaction
 * @returns {Promise<boolean>} true when the interaction was rejected
 */
async function rejectIfOutsideCategory(interaction) {
  if (discordService.isInConfiguredCategory(interaction.channel)) return false;
  await interaction.reply({
    embeds: [
      discordService.embed(
        'error',
        'Unavailable here',
        'This action only works inside the configured ticket category.',
      ),
    ],
    flags: EPHEMERAL,
  });
  return true;
}

/**
 * Map an orderService failure reason to a user-facing message.
 * @param {object} result
 * @returns {string}
 */
function describeFailure(result) {
  switch (result.reason) {
    case 'NOT_FOUND':
      return 'No invoice was found for the details you provided. Double-check the invoice ID or email.';
    case 'NOT_COMPLETED':
      return `That invoice is not completed yet (current status: \`${result.status}\`).`;
    case 'NO_CONFIGURED_PRODUCT':
      return 'That invoice does not contain a product handled by this bot.';
    case 'ALREADY_PROCESSED':
      return 'This invoice has already been used to claim a product.';
    case 'DELIVERY_ERROR':
      return `Something went wrong while delivering your product: ${result.error}\nPlease try again or contact staff.`;
    case 'NOT_DELIVERED':
      return 'No active delivery was found for this ticket.';
    case 'ALREADY_REDEEMED':
      return `This product was already redeemed. The price was restored to ${result.restoredPrice} Robux.`;
    case 'NO_MIRROR':
      return 'No mirror product is configured for price restoration. Contact staff.';
    case 'BAD_MIRROR_PRICE':
      return 'The mirror product returned an invalid price. Contact staff.';
    case 'RESTORE_ERROR':
      return `Failed to restore the product price: ${result.error}\nContact staff.`;
    default:
      return 'An unexpected error occurred. Please contact staff.';
  }
}

// --- Handlers --------------------------------------------------------------

/**
 * "Create Ticket" button — opens a private ticket channel.
 * @param {import('discord.js').ButtonInteraction} interaction
 */
async function handleTicketCreate(interaction) {
  if (await rejectIfOutsideCategory(interaction)) return;

  await interaction.deferReply({ flags: EPHEMERAL });

  // Prevent a member from opening many tickets at once.
  const store = db.load();
  const openTicket = Object.entries(store.tickets).find(
    ([, t]) => t.userId === interaction.user.id && t.open,
  );
  if (openTicket) {
    const existing = interaction.guild.channels.cache.get(openTicket[0]);
    if (existing) {
      return interaction.editReply({
        embeds: [
          discordService.embed(
            'warning',
            'Ticket already open',
            `You already have an open ticket: <#${existing.id}>.`,
          ),
        ],
      });
    }
    // Stale entry — the channel no longer exists.
    delete store.tickets[openTicket[0]];
    await db.persist();
  }

  const channel = await discordService.createTicketChannel(interaction.guild, interaction.user);
  store.tickets[channel.id] = {
    userId: interaction.user.id,
    open: true,
    openedAt: new Date().toISOString(),
  };
  await db.persist();

  const intro = discordService.embed(
    'primary',
    'Verify your purchase',
    `Welcome <@${interaction.user.id}>!\n\n` +
      'Click **Verify Purchase** and provide either your **Invoice ID** ' +
      'or the **email** used at checkout. Your promo code will be delivered privately.',
  );
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('ticket_verify')
      .setLabel('Verify Purchase')
      .setStyle(ButtonStyle.Success)
      .setEmoji('✅'),
  );
  await channel.send({ content: `<@${interaction.user.id}>`, embeds: [intro], components: [row] });

  return interaction.editReply({
    embeds: [
      discordService.embed('success', 'Ticket created', `Your ticket is ready: <#${channel.id}>.`),
    ],
  });
}

/**
 * "Verify Purchase" button — opens the invoice/email modal.
 * @param {import('discord.js').ButtonInteraction} interaction
 */
async function handleTicketVerify(interaction) {
  if (await rejectIfOutsideCategory(interaction)) return;

  const modal = new ModalBuilder()
    .setCustomId('verify_modal')
    .setTitle('Verify your purchase');

  const invoiceInput = new TextInputBuilder()
    .setCustomId('invoice_id')
    .setLabel('Invoice ID (leave blank to use email)')
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(100);

  const emailInput = new TextInputBuilder()
    .setCustomId('email')
    .setLabel('Email used at checkout (if no invoice ID)')
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(254);

  modal.addComponents(
    new ActionRowBuilder().addComponents(invoiceInput),
    new ActionRowBuilder().addComponents(emailInput),
  );

  await interaction.showModal(modal);
}

/**
 * Modal submission — runs verification and delivery.
 * @param {import('discord.js').ModalSubmitInteraction} interaction
 */
async function handleVerifyModal(interaction) {
  if (await rejectIfOutsideCategory(interaction)) return;

  const invoiceId = interaction.fields.getTextInputValue('invoice_id').trim();
  const email = interaction.fields.getTextInputValue('email').trim();

  if (!invoiceId && !email) {
    return interaction.reply({
      embeds: [
        discordService.embed('error', 'Missing details', 'Provide either an invoice ID or an email.'),
      ],
      flags: EPHEMERAL,
    });
  }

  // Verification touches external APIs — defer to avoid the 3s timeout.
  await interaction.deferReply({ flags: EPHEMERAL });

  let result;
  try {
    result = await orderService.processVerification({
      invoiceId: invoiceId || undefined,
      email: email || undefined,
      member: interaction.member,
      channelId: interaction.channelId,
    });
  } catch (err) {
    logger.error('Verification crashed', err);
    return interaction.editReply({
      embeds: [
        discordService.embed('error', 'Verification failed', 'An internal error occurred. Contact staff.'),
      ],
    });
  }

  if (!result.ok) {
    return interaction.editReply({
      embeds: [discordService.embed('error', 'Verification failed', describeFailure(result))],
    });
  }

  const successEmbed = discordService
    .embed(
      'success',
      'Purchase verified!',
      `**Product:** ${result.productName}\n` +
        `**Your promo code:** \`${result.code}\`\n\n` +
        'Redeem your product in-game now. Once redeemed, click ' +
        '**I Have Redeemed** below so the price can be restored.',
    )
    .setFooter({ text: 'Keep this code private — it can only be used once.' });

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`redeem:${result.invoiceId}`)
      .setLabel('I Have Redeemed')
      .setStyle(ButtonStyle.Primary)
      .setEmoji('🔄'),
  );

  return interaction.editReply({ embeds: [successEmbed], components: [row] });
}

/**
 * "I Have Redeemed" button — restores the product price.
 * @param {import('discord.js').ButtonInteraction} interaction
 */
async function handleRedeem(interaction) {
  if (await rejectIfOutsideCategory(interaction)) return;

  const invoiceId = interaction.customId.split(':')[1];
  const store = db.load();
  const record = store.invoices[invoiceId];

  // Only the original buyer may trigger the restore.
  if (record && record.userId !== interaction.user.id) {
    return interaction.reply({
      embeds: [
        discordService.embed('error', 'Not your ticket', 'Only the buyer can confirm redemption.'),
      ],
      flags: EPHEMERAL,
    });
  }

  await interaction.deferReply({ flags: EPHEMERAL });

  let result;
  try {
    result = await orderService.processRedemption(invoiceId);
  } catch (err) {
    logger.error('Redemption crashed', err);
    return interaction.editReply({
      embeds: [discordService.embed('error', 'Restore failed', 'An internal error occurred. Contact staff.')],
    });
  }

  if (!result.ok) {
    return interaction.editReply({
      embeds: [discordService.embed('warning', 'Could not restore', describeFailure(result))],
    });
  }

  return interaction.editReply({
    embeds: [
      discordService.embed(
        'success',
        'Price restored',
        `The product price has been restored to **${result.restoredPrice} Robux**. Thank you!`,
      ),
    ],
  });
}

// --- Router ----------------------------------------------------------------

module.exports = {
  name: Events.InteractionCreate,
  once: false,
  /**
   * @param {import('discord.js').Interaction} interaction
   * @param {import('discord.js').Client} client
   */
  async execute(interaction, client) {
    try {
      if (interaction.isChatInputCommand()) {
        const command = client.commands.get(interaction.commandName);
        if (!command) return;
        return await command.execute(interaction, client);
      }

      if (interaction.isButton()) {
        if (interaction.customId === 'ticket_create') return await handleTicketCreate(interaction);
        if (interaction.customId === 'ticket_verify') return await handleTicketVerify(interaction);
        if (interaction.customId.startsWith('redeem:')) return await handleRedeem(interaction);
        return;
      }

      if (interaction.isModalSubmit()) {
        if (interaction.customId === 'verify_modal') return await handleVerifyModal(interaction);
        return;
      }
    } catch (err) {
      logger.error('Unhandled interaction error', err);
      const payload = {
        embeds: [
          discordService.embed('error', 'Error', 'An unexpected error occurred. Please try again.'),
        ],
        flags: EPHEMERAL,
      };
      try {
        if (interaction.deferred || interaction.replied) {
          await interaction.editReply(payload);
        } else if (interaction.isRepliable()) {
          await interaction.reply(payload);
        }
      } catch (replyErr) {
        logger.error('Failed to send error response', replyErr);
      }
    }
  },
};
