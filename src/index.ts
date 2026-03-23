#!/usr/bin/env node

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

const GATEWAY_URL = process.env.OPENCLAW_GATEWAY_URL ?? "http://localhost:18789";
const GATEWAY_TOKEN = process.env.OPENCLAW_GATEWAY_TOKEN ?? "";

if (!GATEWAY_TOKEN) {
  process.stderr.write(
    "Warning: OPENCLAW_GATEWAY_TOKEN is not set. Requests will likely fail.\n"
  );
}

const server = new Server(
  {
    name: "openclaw-mcp",
    version: "0.1.0",
  },
  {
    capabilities: {
      tools: {},
    },
  }
);

// List available tools
server.setRequestHandler(ListToolsRequestSchema, async () => {
  return {
    tools: [
      {
        name: "ask_agent",
        description:
          "Send a message to an OpenClaw agent and get their response. Use agent names like 'daemon', 'soren', 'ash', 'mira', 'jace', 'pip'.",
        inputSchema: {
          type: "object",
          properties: {
            agent: {
              type: "string",
              description:
                "The agent to message (e.g. 'daemon', 'soren', 'ash')",
            },
            message: {
              type: "string",
              description: "The message to send to the agent",
            },
          },
          required: ["agent", "message"],
        },
      },
      {
        name: "list_agents",
        description:
          "List all available OpenClaw agents from the gateway.",
        inputSchema: {
          type: "object",
          properties: {},
          required: [],
        },
      },
      {
        name: "agent_status",
        description:
          "Check the status of a specific OpenClaw agent session.",
        inputSchema: {
          type: "object",
          properties: {
            agent: {
              type: "string",
              description: "The agent name to check status for",
            },
          },
          required: ["agent"],
        },
      },
    ],
  };
});

// Handle tool calls
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  try {
    switch (name) {
      case "ask_agent": {
        const agent = args?.agent as string;
        const message = args?.message as string;

        if (!agent || !message) {
          return {
            content: [{ type: "text", text: "Error: 'agent' and 'message' are required." }],
            isError: true,
          };
        }

        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 120_000);

        try {
          const response = await fetch(`${GATEWAY_URL}/v1/chat/completions`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${GATEWAY_TOKEN}`,
              "x-openclaw-session-key": `agent:${agent}:mcp`,
            },
            body: JSON.stringify({
              model: `openclaw:${agent}`,
              stream: false,
              messages: [{ role: "user", content: message }],
            }),
            signal: controller.signal,
          });

          clearTimeout(timeout);

          if (!response.ok) {
            const errText = await response.text().catch(() => response.statusText);
            return {
              content: [
                {
                  type: "text",
                  text: `Error from gateway (${response.status}): ${errText}`,
                },
              ],
              isError: true,
            };
          }

          const data = (await response.json()) as {
            choices?: Array<{ message?: { content?: string } }>;
          };

          const text =
            data?.choices?.[0]?.message?.content ??
            JSON.stringify(data, null, 2);

          return {
            content: [{ type: "text", text }],
          };
        } catch (err: unknown) {
          clearTimeout(timeout);
          const msg = err instanceof Error ? err.message : String(err);
          return {
            content: [{ type: "text", text: `Request failed: ${msg}` }],
            isError: true,
          };
        }
      }

      case "list_agents": {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 30_000);

        try {
          const response = await fetch(`${GATEWAY_URL}/v1/models`, {
            headers: {
              Authorization: `Bearer ${GATEWAY_TOKEN}`,
            },
            signal: controller.signal,
          });

          clearTimeout(timeout);

          if (!response.ok) {
            const errText = await response.text().catch(() => response.statusText);
            return {
              content: [
                {
                  type: "text",
                  text: `Error fetching agents (${response.status}): ${errText}`,
                },
              ],
              isError: true,
            };
          }

          const data = (await response.json()) as {
            data?: Array<{ id: string; object?: string; owned_by?: string }>;
          };

          const models = data?.data ?? [];

          if (models.length === 0) {
            return {
              content: [{ type: "text", text: "No agents found." }],
            };
          }

          const lines = models.map((m) => {
            const name = m.id.replace(/^openclaw:/, "");
            return `- ${name} (id: ${m.id})`;
          });

          return {
            content: [
              {
                type: "text",
                text: `Available OpenClaw agents:\n${lines.join("\n")}`,
              },
            ],
          };
        } catch (err: unknown) {
          clearTimeout(timeout);
          const msg = err instanceof Error ? err.message : String(err);
          return {
            content: [{ type: "text", text: `Request failed: ${msg}` }],
            isError: true,
          };
        }
      }

      case "agent_status": {
        const agent = args?.agent as string;

        if (!agent) {
          return {
            content: [{ type: "text", text: "Error: 'agent' is required." }],
            isError: true,
          };
        }

        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 30_000);

        try {
          const response = await fetch(`${GATEWAY_URL}/v1/models`, {
            headers: {
              Authorization: `Bearer ${GATEWAY_TOKEN}`,
            },
            signal: controller.signal,
          });

          clearTimeout(timeout);

          if (!response.ok) {
            const errText = await response.text().catch(() => response.statusText);
            return {
              content: [
                {
                  type: "text",
                  text: `Error checking status (${response.status}): ${errText}`,
                },
              ],
              isError: true,
            };
          }

          const data = (await response.json()) as {
            data?: Array<{ id: string; created?: number; owned_by?: string }>;
          };

          const models = data?.data ?? [];
          const match = models.find(
            (m) =>
              m.id === agent ||
              m.id === `openclaw:${agent}` ||
              m.id.toLowerCase() === agent.toLowerCase()
          );

          if (!match) {
            return {
              content: [
                {
                  type: "text",
                  text: `Agent '${agent}' not found. Run list_agents to see available agents.`,
                },
              ],
            };
          }

          const agentName = match.id.replace(/^openclaw:/, "");
          const lastActivity = match.created
            ? new Date(match.created * 1000).toISOString()
            : "unknown";

          return {
            content: [
              {
                type: "text",
                text: [
                  `Agent: ${agentName}`,
                  `Model ID: ${match.id}`,
                  `Owned by: ${match.owned_by ?? "unknown"}`,
                  `Last activity: ${lastActivity}`,
                  `Status: active`,
                ].join("\n"),
              },
            ],
          };
        } catch (err: unknown) {
          clearTimeout(timeout);
          const msg = err instanceof Error ? err.message : String(err);
          return {
            content: [{ type: "text", text: `Request failed: ${msg}` }],
            isError: true,
          };
        }
      }

      default:
        return {
          content: [{ type: "text", text: `Unknown tool: ${name}` }],
          isError: true,
        };
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      content: [{ type: "text", text: `Unexpected error: ${msg}` }],
      isError: true,
    };
  }
});

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write(`OpenClaw MCP server running (gateway: ${GATEWAY_URL})\n`);
}

main().catch((err) => {
  process.stderr.write(`Fatal: ${err}\n`);
  process.exit(1);
});
