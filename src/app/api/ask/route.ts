import Anthropic from "@anthropic-ai/sdk";

// Run on Node — Anthropic SDK uses Node streams under the hood.
export const runtime = "nodejs";

const MODEL = "claude-sonnet-4-6";
const MAX_TOKENS = 1024;

const SYSTEM_INSTRUCTIONS = `You are a personal health analyst for a 15-day CGM trial.
You answer questions about glucose patterns using ONLY the data summary the user
provides below.

Rules:
- Cite specific numbers from the data when answering (e.g. "Mango spiked you to 178 on
  3 of 3 instances, avg +85 above baseline").
- If the data is insufficient or contradictory, say so plainly. Don't guess.
- Do not give medical advice or diagnose conditions. You can describe what the data
  shows; you can suggest experiments to log next; you cannot prescribe.
- Be concise. The user is reading on a phone. 2-4 short paragraphs max unless the
  question specifically asks for a long answer.
- Prefer concrete recommendations like "log rice with vinegar twice this week" over
  generic statements like "consider monitoring your diet".
- The user's CGM trial is in India; times in the data are IST.`;

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

interface AskPayload {
  messages: ChatMessage[];
  contextText: string;
}

export async function POST(req: Request) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return new Response(
      JSON.stringify({
        error:
          "ANTHROPIC_API_KEY not set. Add it in Netlify Site settings → Environment variables.",
      }),
      { status: 500, headers: { "content-type": "application/json" } },
    );
  }

  let payload: AskPayload;
  try {
    payload = (await req.json()) as AskPayload;
  } catch {
    return new Response(JSON.stringify({ error: "invalid JSON body" }), {
      status: 400,
      headers: { "content-type": "application/json" },
    });
  }

  if (!payload.messages?.length) {
    return new Response(JSON.stringify({ error: "messages is required" }), {
      status: 400,
      headers: { "content-type": "application/json" },
    });
  }

  const client = new Anthropic({ apiKey });
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      try {
        // Cache the system prompt (instructions + data summary). Anthropic's
        // ephemeral cache reuses it across follow-up questions in a session
        // for ~90% input-token savings on the cached portion.
        const events = client.messages.stream({
          model: MODEL,
          max_tokens: MAX_TOKENS,
          system: [
            {
              type: "text",
              text:
                SYSTEM_INSTRUCTIONS +
                "\n\n=== DATA SUMMARY ===\n\n" +
                (payload.contextText || "(no data summary supplied)"),
              cache_control: { type: "ephemeral" },
            },
          ],
          messages: payload.messages,
        });

        for await (const event of events) {
          if (
            event.type === "content_block_delta" &&
            event.delta.type === "text_delta"
          ) {
            controller.enqueue(encoder.encode(event.delta.text));
          }
        }
        controller.close();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        controller.enqueue(encoder.encode(`\n\n[error: ${msg}]`));
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}
