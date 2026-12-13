import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { OranzeAPIError, OranzeAuthRequiredError } from '../api/client.js';

/**
 * A failure to show the user as written: bad input, or an outcome such as
 * "nothing was added". Anything else thrown is reported as an unexpected error.
 */
export class ToolError extends Error {}

export class NotedError extends Error {
  constructor(
    override readonly cause: unknown,
    readonly note: string,
  ) {
    super(note);
  }
}

function errorText(err: unknown): string {
  if (err instanceof NotedError) return `${errorText(err.cause)}\n${err.note}`;
  if (err instanceof OranzeAuthRequiredError) {
    return (
      '🔒 Not signed in to Shopee.\n\n' +
      'Shopee blocks anonymous product requests. Quit the MCP client and run ' +
      '`npx -y @farelra/oranze login` in a terminal to sign in.\n\n' +
      'The session is saved and reused; retry your request afterwards.'
    );
  }
  if (err instanceof OranzeAPIError) return `❌ Shopee API Error: ${err.message}`;
  if (err instanceof ToolError) return `❌ ${err.message}`;
  if (err instanceof Error) return `❌ Error: ${err.message}`;
  return '❌ Unknown error occurred';
}

export interface ToolOutput {
  text: string;
  data: Record<string, unknown>;
}

/**
 * Run a tool handler and wrap its output as an MCP result. A throw becomes an
 * `isError` result rather than a protocol error, so the model reads the reason.
 */
export async function withErrorHandling(
  fn: () => Promise<string | ToolOutput>,
): Promise<CallToolResult> {
  try {
    const out = await fn();
    if (typeof out === 'string') return { content: [{ type: 'text', text: out }] };
    return { content: [{ type: 'text', text: out.text }], structuredContent: out.data };
  } catch (err) {
    return { content: [{ type: 'text', text: errorText(err) }], isError: true };
  }
}
