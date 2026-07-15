export const config = {
  port: Number(process.env.PORT ?? 3001),
  model: process.env.OPENAI_MODEL ?? "gpt-5.6",
  openaiApiKey: process.env.OPENAI_API_KEY,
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
