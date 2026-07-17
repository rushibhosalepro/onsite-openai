export const config = {
  port: Number(process.env.PORT ?? 3001),
  model: process.env.OPENAI_MODEL ?? "gpt-5.5",
  openaiApiKey: process.env.OPENAI_API_KEY,
  livekitUrl: process.env.LIVEKIT_URL,
  livekitApiKey: process.env.LIVEKIT_API_KEY,
  livekitApiSecret: process.env.LIVEKIT_API_SECRET,
  agentApiSecret: process.env.AGENT_API_SECRET,
  codeTimeoutMs: 3_000,
  maxCodeOutputChars: 5_000,
};

export function requireOpenAiApiKey() {
  if (!config.openaiApiKey)
    throw new Error(
      "OPENAI_API_KEY is required. Add it to apps/api/.env before starting an interview.",
    );
  return config.openaiApiKey;
}

export function requireLiveKitConfig() {
  if (!config.livekitUrl || !config.livekitApiKey || !config.livekitApiSecret)
    throw new Error(
      "LIVEKIT_URL, LIVEKIT_API_KEY, and LIVEKIT_API_SECRET are required for voice mode.",
    );
  return {
    url: config.livekitUrl,
    apiKey: config.livekitApiKey,
    apiSecret: config.livekitApiSecret,
  };
}
