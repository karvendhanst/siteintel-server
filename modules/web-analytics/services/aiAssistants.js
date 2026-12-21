export const AI_ASSISTANTS = Object.freeze([
  {
    name: 'ChatGPT',
    hosts: ['chatgpt.com', 'chat.openai.com'],
    sources: ['chatgpt.com', 'chatgpt', 'openai'],
  },
  { name: 'Perplexity', hosts: ['perplexity.ai'], sources: ['perplexity', 'perplexity.ai'] },
  { name: 'Claude', hosts: ['claude.ai'], sources: ['claude', 'claude.ai'] },
  { name: 'Gemini', hosts: ['gemini.google.com', 'bard.google.com'], sources: ['gemini', 'bard'] },
  {
    name: 'Copilot',
    hosts: ['copilot.microsoft.com', 'copilot.cloud.microsoft'],
    sources: ['copilot'],
  },
  { name: 'DeepSeek', hosts: ['chat.deepseek.com', 'deepseek.com'], sources: ['deepseek'] },
  { name: 'Grok', hosts: ['grok.com'], sources: ['grok'] },
  { name: 'Meta AI', hosts: ['meta.ai'], sources: ['meta.ai'] },
  { name: 'Mistral', hosts: ['chat.mistral.ai'], sources: ['mistral', 'lechat'] },
  { name: 'You.com', hosts: ['you.com'], sources: ['you.com'] },
  { name: 'Phind', hosts: ['phind.com'], sources: ['phind'] },
  { name: 'Poe', hosts: ['poe.com'], sources: ['poe'] },
]);

const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const hostPattern = (hosts) =>
  `^(?:[a-z][a-z0-9+.-]*:)?//(?:[^/?#]+\\.)?(?:${hosts.map(escape).join('|')})(?:[:/?#]|$)`;

const referrer = { $toLower: { $ifNull: ['$referrer', ''] } };
const utmSource = {
  $toLower: { $trim: { input: { $ifNull: ['$campaignData.campaign_source', ''] } } },
};

export const aiAssistantExpr = (noneValue) => ({
  $switch: {
    branches: AI_ASSISTANTS.map((assistant) => ({
      case: {
        $or: [
          { $regexMatch: { input: referrer, regex: hostPattern(assistant.hosts) } },
          { $in: [utmSource, assistant.sources] },
        ],
      },
      then: assistant.name,
    })),
    default: noneValue,
  },
});
