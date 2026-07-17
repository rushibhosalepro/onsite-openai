export function normalizeInterviewContent(value: string) {
  return value
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/\r\n?/g, "\n");
}

export function normalizeCodeContent(value: string) {
  // Code is not HTML. In particular, JSX and template strings must preserve
  // angle brackets exactly as the candidate typed them.
  return value.replace(/\r\n?/g, "\n");
}
