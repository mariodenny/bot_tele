import { SettingService } from '../setting/SettingService.js';
import { ChatService } from '../chat/ChatService.js';

const GROQ_ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';

const QUESTION_PREFIX_REGEX =
  /^(what|how|why|who|when|where|which|can you|could you|explain|tell me|apa|apakah|bagaimana|gimana|kenapa|mengapa|siapa|kapan|dimana|di mana|berapa|tolong|jelaskan|bantu)\b/i;

export const AiService = {
  isQuestionMessage(text, botUsername = '', isReplyToBot = false) {
    if (!text) return false;
    const trimmed = text.trim();
    if (!trimmed || trimmed.startsWith('/')) return false;

    if (isReplyToBot) return true;

    if (botUsername && trimmed.toLowerCase().includes(`@${botUsername.toLowerCase()}`)) {
      return true;
    }

    if (trimmed.length < 4) return false;
    if (trimmed.includes('?')) return true;
    if (QUESTION_PREFIX_REGEX.test(trimmed)) return true;

    return false;
  },

  async askGroq({ prompt, chatId = null, senderName = 'User', includeContext = true }) {
    const apiKey = process.env.GROQ_API_KEY;
    if (!apiKey) {
      throw new Error('GROQ_API_KEY is not configured in .env');
    }

    const [model, systemPrompt] = await Promise.all([
      SettingService.getSetting('ai_model', process.env.GROQ_MODEL || 'openai/gpt-oss-120b'),
      SettingService.getSetting(
        'ai_system_prompt',
        'You are a helpful, concise assistant in a Telegram group. Answer questions accurately in the same language the user asks.'
      ),
    ]);

    const messages = [{ role: 'system', content: systemPrompt }];

    if (includeContext && chatId) {
      const history = await ChatService.getConversationContext(chatId, 6);
      for (const item of history) {
        if (!item.message_text) continue;
        if (item.is_ai_reply || item.direction === 'outgoing') {
          messages.push({ role: 'assistant', content: item.message_text });
        } else {
          const author = item.sender_name ? `${item.sender_name}: ` : '';
          messages.push({ role: 'user', content: `${author}${item.message_text}` });
        }
      }
    }

    messages.push({
      role: 'user',
      content: `${senderName}: ${prompt}`,
    });

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 35000);

    try {
      const response = await fetch(GROQ_ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: model || 'openai/gpt-oss-120b',
          messages,
          temperature: 0.6,
          max_tokens: 1024,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errBody = await response.text();
        throw new Error(`Groq API error (${response.status}): ${errBody.slice(0, 300)}`);
      }

      const data = await response.json();
      const content = data?.choices?.[0]?.message?.content?.trim();

      if (!content) {
        throw new Error('Groq API returned an empty response.');
      }

      // Telegram message limit is 4096 chars
      return content.length > 3900 ? `${content.slice(0, 3900)}\n\n...(truncated)` : content;
    } finally {
      clearTimeout(timeout);
    }
  },
};
