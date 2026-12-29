// SealedQuote MCP server type definitions (hand-written).
// Hand-rolled MCP over stdio: newline-delimited JSON-RPC 2.0, zero deps.

import type { SellerEntry, Store } from './index.js';

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export const MCP_TOOLS: McpTool[];

/** MCP protocol versions this server supports (version negotiation). */
export const SUPPORTED_PROTOCOL_VERSIONS: string[];

/** Maximum stdio line size in bytes; longer lines get a JSON-RPC error. */
export const MAX_STDIO_LINE_BYTES: number;

export interface McpHandlerOptions {
  version?: string;
  /** Extra owner-configured sellers next to the primary store. */
  sellers?: SellerEntry[];
}

export interface JsonRpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export type McpHandler = (message: JsonRpcMessage) => Record<string, unknown> | null;

/**
 * Create a JSON-RPC handler bound to a primary seller store (plus optional
 * extra sellers, owner-configured once — { catalog } entries become
 * persistent stores for the session). Negotiation is one round per seller
 * per session; notifications (no id) never execute tools; unknown tool
 * arguments are rejected; the arbitrate ceiling is never echoed.
 * create_order_handoff takes no checkoutUrl/webhookUrl — catalog only.
 */
export function createMcpHandler(store: Store, options?: McpHandlerOptions): McpHandler;

export interface ServeMcpStdioOptions extends McpHandlerOptions {
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
}

export function serveMcpStdio(store: Store, options?: ServeMcpStdioOptions): void;
