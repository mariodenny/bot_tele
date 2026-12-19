import { SettingService } from '../setting/SettingService.js';

const MEMBERSHIP_CACHE_TTL_MS = 60 * 1000;
const membershipCache = new Map();

export function invalidateMembershipCache(userId = null) {
  if (userId === null) {
    membershipCache.clear();
    return;
  }
  membershipCache.delete(String(userId));
}

export function isBotOwner(telegramUserId) {
  if (!process.env.TELEGRAM_ID || !telegramUserId) return false;
  return String(telegramUserId) === String(process.env.TELEGRAM_ID).trim();
}

function isMemberStatusValid(member) {
  if (!member || !member.status) return false;
  if (['creator', 'administrator', 'member'].includes(member.status)) return true;
  if (member.status === 'restricted' && member.is_member === true) return true;
  return false;
}

async function checkUserInAnyAllowedGroup(telegram, userId, activeGroups) {
  const cacheKey = String(userId);
  const cached = membershipCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.allowed;
  }

  let allowed = false;
  for (const group of activeGroups) {
    try {
      const member = await telegram.getChatMember(group.chat_id, userId);
      if (isMemberStatusValid(member)) {
        allowed = true;
        break;
      }
    } catch {
      // Bot might have been removed from one group or user never interacted; continue checking others
    }
  }

  membershipCache.set(cacheKey, {
    allowed,
    expiresAt: Date.now() + MEMBERSHIP_CACHE_TTL_MS,
  });

  return allowed;
}

export function createGroupGateMiddleware() {
  return async (ctx, next) => {
    // Always process bot membership updates (bot added/removed from groups) and chat_member cache updates
    if (ctx.updateType === 'my_chat_member' || ctx.updateType === 'chat_member') {
      if (ctx.chatMember?.new_chat_member?.user?.id) {
        invalidateMembershipCache(ctx.chatMember.new_chat_member.user.id);
      }
      return next();
    }

    const userId = ctx.from?.id;
    const chatId = ctx.chat?.id;
    const chatType = ctx.chat?.type;

    if (!userId) return next();

    // Check if strict group access control is enabled
    const groupAccessOnly = await SettingService.getBoolean('group_access_only', true);
    if (!groupAccessOnly) {
      return next();
    }

    // Allow the bot owner to bootstrap/register groups using /setgroup, /setstream, /id, /groups
    const text = ctx.message?.text || '';
    const isBootstrapCommand = /^\/(setgroup|registergroup|setstream|groups|id)(@\w+)?\b/i.test(text.trim());
    if (isBotOwner(userId) && isBootstrapCommand) {
      return next();
    }

    const activeGroups = await SettingService.getActiveGroups();

    // If no allowed group is registered yet
    if (activeGroups.length === 0) {
      if (isBotOwner(userId)) {
        // Owner can still interact during initial setup, with a subtle reminder on /start
        return next();
      }
      if (chatType === 'private') {
        await ctx.reply(
          '🔒 Bot access is restricted to official group members, and no group has been registered yet. Please ask the administrator to add the bot to the group and run /setgroup.'
        );
      }
      return;
    }

    // If message is inside a registered allowed group, sender is an active participant of that group
    if (chatType === 'group' || chatType === 'supergroup') {
      const isAllowedGroup = activeGroups.some((g) => String(g.chat_id) === String(chatId));
      if (isAllowedGroup) {
        return next();
      }
      // Message came from an unregistered group
      if (isBotOwner(userId)) {
        return next();
      }
      return;
    }

    // For private chats (and callback queries in private chats), verify membership via Telegram API
    const isMember = await checkUserInAnyAllowedGroup(ctx.telegram, userId, activeGroups);
    if (isMember) {
      return next();
    }

    const groupNames = activeGroups.map((g) => `• ${g.title}`).join('\n');
    const denyMessage =
      `🔒 Access Denied.\n\n` +
      `This bot is strictly accessible only to members who have joined the authorized group:\n${groupNames}\n\n` +
      `Please join the group first, then try again.`;

    if (ctx.callbackQuery) {
      await ctx.answerCbQuery('Access denied: you must join the authorized group first.', {
        show_alert: true,
      });
    } else {
      await ctx.reply(denyMessage);
    }
  };
}
