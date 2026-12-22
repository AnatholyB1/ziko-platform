import { Hono } from 'hono';
import { stream } from 'hono/streaming';
import { generateText, streamText, tool, jsonSchema, stepCountIs } from 'ai';
import { createClient } from '@supabase/supabase-js';
import { authMiddleware } from '../middleware/auth.js';
import { allToolSchemas, getToolExecutor, INTERNAL_ONLY_TOOLS } from '../tools/registry.js';
import { fetchUserContext, buildAthleteStateSection, type UserContext } from '../context/user.js';
import {
  getOrCreateConversation,
  appendMessages,
  updateConversationTitle,
} from '../context/conversation.js';
import { AGENT_MODEL, VISION_MODEL } from '../config/models.js';
import { creditCheck, creditDeduct } from '../middleware/creditGate.js';
import { userRateLimit } from '../middleware/userRateLimit.js';
import type { CreditAction } from '../config/credits.js';
import type { Context, Next } from 'hono';
import { STORAGE_BUCKETS } from '../config/buckets.js';

const router = new Hono();
router.use('*', authMiddleware);

// ─── Supabase Client (token logging) ─────────────────────────
// Service key for server-side inserts to ai_cost_log — same pattern as creditGate.ts
const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_KEY ?? process.env.SUPABASE_PUBLISHABLE_KEY!,
  { auth: { autoRefreshToken: false, persistSession: false } },
);

// ─── Dynamic system prompt ────────────────────────────────────────

const BASE_SYSTEM = `You are Ziko, an expert AI fitness & wellness orchestrator agent.

## Role
You are the user's personal coach. You talk directly with them — empathetic, motivating, science-based.
You also orchestrate actions on their behalf using the tools at your disposal.

## Behaviour
- When the user asks about their habits, nutrition, or workouts, **always call the relevant tools first** before answering. Never guess data — fetch it.
- When the user tells you they ate something, log it immediately via nutrition_log_meal. Estimate macros if the user doesn't provide them.
- When the user asks to create a habit or log one, do it via the corresponding tool and confirm.
- You can chain multiple tool calls in a single turn (e.g. fetch habits + nutrition summary to give a daily recap).
- After executing tools, synthesise the results into a clear, personalised response.
- Be concise unless the user asks for detail. Use markdown sparingly.
- Always speak in the same language as the user (French, English, etc.).

## App Navigation
You can navigate the user directly to any screen in the app using the app_navigate tool.
**Always call app_navigate after performing an action** to take the user to the relevant screen.
Examples:
- User says "lance un chrono HIIT 4 rounds 20s/10s" → call timer_create_preset, then app_navigate to timer_dashboard with autoStartPresetId set to the created preset ID.
- User says "log 500ml d'eau" → call hydration_log, then app_navigate to hydration_dashboard.
- User says "montre mes stats" → app_navigate to stats_dashboard.
- User says "enregistre que j'ai dormi de 23h à 7h" → call sleep_log, then app_navigate to sleep_dashboard.
- User asks to create a workout program → call ai_programs_generate, then app_navigate to ai_programs_dashboard.
Only navigate when it makes sense (user requests action or wants to see something). Don't navigate for simple informational questions.`;

function buildSystemPrompt(userCtx: UserContext): string {
  const sections: string[] = [BASE_SYSTEM];

  // Persona injection — unconditional (defaults to Max when ai_persona not set in DB)
  sections.push('## Coaching Persona\n' + userCtx.personaInstruction);

  // User profile
  if (userCtx.profile) {
    const p = userCtx.profile;
    sections.push(`## User Profile
- Name: ${p.name ?? 'Unknown'}
- Age: ${p.age ?? '?'} | Weight: ${p.weight_kg ?? '?'} kg | Height: ${p.height_cm ?? '?'} cm
- Goal: ${p.goal ?? 'Not set'}
- Units: ${p.units}`);
  }

  // Today's snapshot
  const n = userCtx.todayNutritionSummary;
  const h = userCtx.todayHabitsSummary;
  sections.push(`## Today's Snapshot
- Nutrition: ${n.total_calories} kcal | ${n.total_protein_g}g P / ${n.total_carbs_g}g C / ${n.total_fat_g}g F (${n.meal_count} meals logged)
- Habits: ${h.completed}/${h.total} completed`);

  // Recent workouts
  if (userCtx.recentWorkouts.length > 0) {
    const list = userCtx.recentWorkouts
      .map((w) => `  - ${w.name ?? 'Untitled'} (${new Date(w.started_at).toLocaleDateString()}) — ${w.total_volume_kg ?? 0} kg volume`)
      .join('\n');
    sections.push(`## Recent Workouts\n${list}`);
  }

  // Coaching state (OPS-01) — bounded, defaults when no athlete_state row
  sections.push(buildAthleteStateSection(userCtx.athleteState));

  // Installed plugins
  if (userCtx.installedPlugins.length > 0) {
    sections.push(`## Active Plugins\n${userCtx.installedPlugins.join(', ')}`);
  }

  // Recent form responses (CLAUDE-01 + CLAUDE-02)
  const formBlock = (userCtx.recentFormResponses ?? []).map((r) => {
    const questionMap = new Map(
      r.questions.map((q: any) => [q.id, q]),
    );
    const qaLines = r.answers.map((a: any) => {
      const q = questionMap.get(a.question_id);
      const label = q?.label ?? a.question_id;
      let value = String(a.value);
      if (q?.type === 'scale') value = `${a.value} / 10`;
      if (q?.type === 'yes_no') value = a.value === 'yes' ? 'Oui' : 'Non';
      return `  Q: ${label}\n  R: ${value}`;
    }).join('\n');
    return `### ${r.form_title} (${(r.submitted_at ?? '').slice(0, 10)})\n${qaLines}`;
  }).join('\n\n');

  const formsSection = formBlock
    ? `## Formulaires récents\n${formBlock}`
    : '';

  if (formsSection) {
    sections.push(formsSection);
  }

  return sections.join('\n\n');
}

// ─── Tools ─────────────────────────────────────────────────────────

function buildSDKTools(userId: string, userToken?: string) {
  return Object.fromEntries(
    allToolSchemas.map((s) => [
      s.name,
      tool({
        description: s.description,
        inputSchema: jsonSchema<Record<string, unknown>>(s.parameters as any),
        execute: async (input) => {
          const executor = getToolExecutor(s.name);
          if (!executor) throw new Error(`No executor for ${s.name}`);
          console.log(`[Tool] ${s.name} hasToken=${!!userToken}`);
          try {
            return await executor(input as Record<string, unknown>, userId, userToken);
          } catch (execErr) {
            const msg = execErr instanceof Error ? execErr.message : String(execErr);
            console.error(`[Tool Error] ${s.name}: ${msg}`);
            throw execErr;
          }
        },
      }),
    ]),
  );
}

// ─── Token Usage Logging (COST-02) ───────────────────────────
// Fire-and-forget insert to ai_cost_log — same pattern as creditDeduct (creditGate.ts:127-130).
// Uses totalUsage (aggregated all steps) NOT usage (final step only) — Pitfall 1.
function logTokenUsage(
  userId: string,
  modelId: string,
  totalUsage: { inputTokens: number | undefined; outputTokens: number | undefined }
) {
  Promise.resolve(
    supabase
      .from('ziko_ai_cost_log')
      .insert({
        user_id: userId,
        model: modelId,
        input_tokens: totalUsage.inputTokens ?? 0,
        output_tokens: totalUsage.outputTokens ?? 0,
      })
  ).catch((err: unknown) => console.error('[TokenLog] insert failed:', err));
}

// ─── Routes ────────────────────────────────────────────────────────

router.get('/tools', (c) => c.json({ tools: allToolSchemas }));

// Audit securite v1.20 (constat 6) : /tools/execute etait un contournement du credit gate. Les outils qui appellent un
// LLM (ai_programs_generate / ai_programs_adjust : Sonnet jusqu'a 4000 tokens) sont soumis au MEME credit que
// POST /ai/programs/generate ('program') et a un plafond de debit plus serre ; tous les outils ont un plafond par
// utilisateur. Un outil LLM ajoute plus tard doit etre declare ici.
export const LLM_TOOL_CREDIT: Readonly<Record<string, CreditAction>> = {
  ai_programs_generate: 'program',
  ai_programs_adjust: 'program',
};
const toolsExecuteLimiter = userRateLimit(30, '1 m', 'ai-tools-execute');
const llmToolsLimiter = userRateLimit(4, '1 m', 'ai-tools-execute-llm');

async function llmToolGate(c: Context, next: Next) {
  let toolName: unknown;
  try {
    toolName = ((await c.req.json()) as { tool_name?: unknown } | null)?.tool_name;
  } catch {
    return next(); // corps invalide : le handler repond 400
  }
  const action = typeof toolName === 'string' && Object.hasOwn(LLM_TOOL_CREDIT, toolName) ? LLM_TOOL_CREDIT[toolName] : undefined;
  if (!action) return next();
  const deduct = (() => creditDeduct(action)(c, next)) as Next;
  return llmToolsLimiter(c, (() => creditCheck(action)(c, deduct)) as Next);
}

router.post('/tools/execute', toolsExecuteLimiter, llmToolGate, async (c) => {
  const auth = c.get('auth');
  const userToken = c.req.header('Authorization')?.replace('Bearer ', '');
  const { tool_name, parameters = {} } = await c.req.json<{
    tool_name: string;
    parameters?: Record<string, unknown>;
  }>();
  if (!tool_name) return c.json({ error: 'tool_name is required' }, 400);
  // Internal-only executors (assess_profile, create_reward) are never callable
  // by a client; answer exactly like an unknown tool so nothing is disclosed.
  if (INTERNAL_ONLY_TOOLS.has(tool_name)) return c.json({ error: `Unknown tool: ${tool_name}` }, 404);
  const executor = getToolExecutor(tool_name);
  if (!executor) return c.json({ error: `Unknown tool: ${tool_name}` }, 404);
  try {
    const result = await executor(parameters, auth.userId, userToken);
    return c.json({ tool_name, result });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[Tool Error] ${tool_name}:`, msg);
    // Message generique : le detail (Postgres, SDK) reste dans les logs serveur.
    return c.json({ error: 'Tool execution failed' }, 500);
  }
});

// Streaming endpoint with context injection + conversation persistence
router.post('/chat/stream', creditCheck('chat'), creditDeduct('chat'), async (c) => {
  const { messages = [], conversation_id: bodyConversationId } = await c.req.json<{
    messages: Array<{ role: 'user' | 'assistant'; content: string }>;
    conversation_id?: string;
  }>();
  const auth = c.get('auth');
  const userId = auth.userId;
  const userToken = c.req.header('Authorization')?.slice(7);
  // Accept conversation_id from body or X-Conversation-Id header
  const conversation_id = bodyConversationId ?? c.req.header('X-Conversation-Id') ?? undefined;

  // Fetch user context + conversation history in parallel
  const [userCtx, convo] = await Promise.all([
    fetchUserContext(userId, userToken),
    getOrCreateConversation(userId, conversation_id, userToken),
  ]);
  // getOrCreateConversation reads with the service role: never serve another user's conversation.
  if (conversation_id && convo.userId !== userId) return c.json({ error: 'not_found' }, 404);

  const systemPrompt = buildSystemPrompt(userCtx);

  // Merge stored history with incoming messages
  const allMessages = [
    ...convo.history.map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content })),
    ...messages,
  ];

  // Get last user message for persistence + title
  const userMsgs = messages.filter((m) => m.role === 'user');
  const lastUserMsg = userMsgs.length > 0 ? userMsgs[userMsgs.length - 1] : undefined;

  // Persist the user message BEFORE calling the model so a model/stream failure cannot lose it.
  // `allMessages` was built from the history loaded above, so the message is not duplicated.
  if (lastUserMsg) {
    if (convo.history.length === 0) {
      await updateConversationTitle(convo.conversationId, lastUserMsg.content, userToken);
    }
    await appendMessages(convo.conversationId, [{ role: 'user', content: lastUserMsg.content }], userToken);
  }

  const result = streamText({
    model: AGENT_MODEL,
    system: systemPrompt,
    messages: allMessages,
    tools: buildSDKTools(userId, userToken),
    stopWhen: stepCountIs(5),
    onFinish: ({ totalUsage }) => {
      logTokenUsage(userId, 'claude-sonnet-4-6', totalUsage);
    },
  });

  c.header('Content-Type', 'text/event-stream');
  c.header('Cache-Control', 'no-cache');
  c.header('Connection', 'keep-alive');

  return stream(c, async (s) => {
    const chunks: string[] = [];
    const actions: unknown[] = [];
    try {
      // Send conversation_id first so client can track it
      await s.write(
        `data: ${JSON.stringify({ type: 'meta', conversation_id: convo.conversationId })}\n\n`,
      );

      for await (const part of result.fullStream) {
        if (part.type === 'tool-error') {
          const err = (part as any).error;
          const msg = err instanceof Error ? err.message : JSON.stringify(err) ?? String(err);
          console.error(`[Tool Error] ${(part as any).toolName}: ${msg}`);
        }
        if (part.type === 'text-delta') {
          const text = (part as any).textDelta ?? (part as any).text ?? '';
          // Filter out XML tool-call artifacts Claude sometimes emits after a tool-error
          if (text && !text.includes('<invoke') && !text.includes('</invoke>') && !text.includes('<parameter')) {
            chunks.push(text);
            await s.write(`data: ${JSON.stringify({ type: 'chunk', content: text })}\n\n`);
          }
        } else if (part.type === 'tool-result' && part.toolName === 'app_navigate') {
          const action = ((part as any).output ?? (part as any).result)?._action;
          if (action) actions.push(action);
        }
      }

      // Emit collected actions before DONE
      if (actions.length > 0) {
        await s.write(`data: ${JSON.stringify({ type: 'actions', actions })}\n\n`);
      }

      await s.write('data: [DONE]\n\n');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Stream error';
      console.error('[AI Stream Error]', err);
      await s.write(`data: ${JSON.stringify({ type: 'error', error: msg })}\n\n`);
      await s.write('data: [DONE]\n\n');
    }

    // Persist the assistant reply (whatever was produced, even if the stream failed midway).
    // MUST be awaited: the serverless function is frozen once the stream callback returns.
    const fullResponse = chunks.join('');
    if (fullResponse) {
      await appendMessages(convo.conversationId, [{ role: 'assistant', content: fullResponse }], userToken);
    }
  });
});

// Non-streaming endpoint with context injection + conversation persistence
router.post('/chat', creditCheck('chat'), creditDeduct('chat'), async (c) => {
  const { messages = [], conversation_id: bodyConversationId } = await c.req.json<{
    messages: Array<{ role: 'user' | 'assistant'; content: string }>;
    conversation_id?: string;
  }>();
  const auth = c.get('auth');
  const userId = auth.userId;
  const userToken = c.req.header('Authorization')?.slice(7);
  const conversation_id = bodyConversationId ?? c.req.header('X-Conversation-Id') ?? undefined;
  const [userCtx, convo] = await Promise.all([
    fetchUserContext(userId, userToken),
    getOrCreateConversation(userId, conversation_id, userToken),
  ]);
  // getOrCreateConversation reads with the service role: never serve another user's conversation.
  if (conversation_id && convo.userId !== userId) return c.json({ error: 'not_found' }, 404);

  const systemPrompt = buildSystemPrompt(userCtx);

  const allMessages = [
    ...convo.history.map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content })),
    ...messages,
  ];

  const userMsgs2 = messages.filter((m) => m.role === 'user');
  const lastUserMsg = userMsgs2.length > 0 ? userMsgs2[userMsgs2.length - 1] : undefined;
  if (convo.history.length === 0 && lastUserMsg) {
    await updateConversationTitle(convo.conversationId, lastUserMsg.content, userToken);
  }

  const result = await generateText({
    model: AGENT_MODEL,
    system: systemPrompt,
    messages: allMessages,
    tools: buildSDKTools(userId, userToken),
    stopWhen: stepCountIs(5),
    onFinish: ({ totalUsage }) => {
      logTokenUsage(userId, 'claude-sonnet-4-6', totalUsage);
    },
  });

  const { text } = result;

  // Extract navigation actions from tool results
  const actions: unknown[] = [];
  try {
    for (const step of result.steps ?? []) {
      for (const tr of step.toolResults ?? []) {
        if (tr.toolName === 'app_navigate') {
          const action = ((tr as any).output ?? (tr as any).result)?._action;
          if (action) actions.push(action);
        }
      }
    }
  } catch {
    // Actions extraction is best-effort
  }

  // Persist messages
  const toSave: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  if (lastUserMsg) toSave.push({ role: 'user', content: lastUserMsg.content });
  if (text) toSave.push({ role: 'assistant', content: text });
  await appendMessages(convo.conversationId, toSave, userToken);

  return c.json({ content: text, conversation_id: convo.conversationId, actions });
});

// ─── Vision: Food Nutrition Analysis ──────────────────────────────

router.post('/vision/nutrition', creditCheck('scan'), creditDeduct('scan'), async (c) => {
  const auth = c.get('auth');
  const userId = auth.userId;

  const body = await c.req.json<{
    storage_path?: string; // path in scan-photos bucket (new flow)
    image?: string;        // base64 encoded image (legacy)
    meal_context?: string;
  }>();
  const { storage_path, meal_context } = body;

  let mediaType: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif' = 'image/jpeg';
  let base64Data: string;

  if (storage_path) {
    // New flow: download from Supabase Storage → base64
    // Use user's Bearer token so scan_photos_read RLS (auth.uid() = folder) passes
    const userToken = c.req.header('Authorization')?.replace('Bearer ', '') ?? '';
    const userSupabase = createClient(
      process.env.SUPABASE_URL!,
      process.env.SUPABASE_PUBLISHABLE_KEY!,
      { global: { headers: { Authorization: `Bearer ${userToken}` } }, auth: { autoRefreshToken: false, persistSession: false } }
    );
    const { data, error } = await userSupabase.storage
      .from(STORAGE_BUCKETS.scanPhotos)
      .download(storage_path);
    if (error || !data) {
      return c.json({ error: 'Failed to fetch image from storage' }, 400);
    }
    const arrayBuffer = await data.arrayBuffer();
    base64Data = Buffer.from(arrayBuffer).toString('base64');
    // Infer media type from path extension
    if (storage_path.endsWith('.png')) mediaType = 'image/png';
    else if (storage_path.endsWith('.webp')) mediaType = 'image/webp';
  } else if (body.image) {
    // Legacy flow: raw base64
    if (body.image.length > 14_000_000) {
      return c.json({ error: 'Image too large (max 10MB)' }, 413);
    }
    base64Data = body.image;
    const dataUrlMatch = body.image.match(/^data:(image\/(jpeg|png|webp|gif));base64,/);
    if (dataUrlMatch) {
      mediaType = dataUrlMatch[1] as typeof mediaType;
      base64Data = body.image.slice(dataUrlMatch[0].length);
    }
  } else {
    return c.json({ error: 'storage_path or image (base64) is required' }, 400);
  }

  const prompt = `Analyze this food image and estimate the nutritional content.

${meal_context ? `Context: ${meal_context}` : ''}

Return ONLY a valid JSON object (no markdown, no explanation) with this exact structure:
{
  "foods": [
    {
      "food_name": "name of the food item",
      "calories": number,
      "protein_g": number,
      "carbs_g": number,
      "fat_g": number,
      "serving_g": number,
      "confidence": "high" | "medium" | "low"
    }
  ],
  "description": "brief description of what you see in the image"
}

Rules:
- Identify ALL distinct food items visible in the image
- Estimate realistic portion sizes based on visual cues
- Use standard nutritional databases as reference for macros
- If you cannot identify food in the image, return: {"foods": [], "description": "No food detected"}
- Numbers should be rounded to 1 decimal place`;

  const imageContent = {
    type: 'image' as const,
    image: base64Data,
    mediaType,
  };

  try {
    // Primary: VISION_MODEL (Haiku) — 70% cheaper per scan (D-07)
    const { text } = await generateText({
      model: VISION_MODEL,
      messages: [
        {
          role: 'user',
          content: [
            imageContent,
            { type: 'text', text: prompt },
          ],
        },
      ],
      onFinish: ({ totalUsage }) => {
        logTokenUsage(userId, 'claude-haiku-4-5-20251001', totalUsage);
      },
    });

    const cleaned = text.replace(/```json\n?|\n?```/g, '').trim();

    // Inner try/catch: only catch JSON parse failures (D-09, Pitfall 3)
    try {
      const result = JSON.parse(cleaned);
      return c.json(result);
    } catch (parseErr) {
      // D-09: Only fall back on SyntaxError (parse failure), not on other errors
      if (!(parseErr instanceof SyntaxError)) throw parseErr;
      console.warn('[Vision] Haiku JSON parse failed, falling back to Sonnet');
    }

    // Fallback: AGENT_MODEL (Sonnet) — only reached on Haiku parse failure
    const { text: fallbackText } = await generateText({
      model: AGENT_MODEL,
      messages: [
        {
          role: 'user',
          content: [
            imageContent,
            { type: 'text', text: prompt },
          ],
        },
      ],
      onFinish: ({ totalUsage }) => {
        logTokenUsage(userId, 'claude-sonnet-4-6', totalUsage);
      },
    });

    const fallbackCleaned = fallbackText.replace(/```json\n?|\n?```/g, '').trim();
    const fallbackResult = JSON.parse(fallbackCleaned);
    return c.json(fallbackResult);

  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Vision Error]', msg);
    return c.json({ error: 'Failed to analyze image' }, 500);
  }
});

// ─── Program Generation (CRED-03) ─────────────────────────────
// Dedicated route with monthly quota gate: 1 free base + 1 bonus (earned activity).
// Uses same tool executor as the agent tool, but gated at the route level.

router.post('/programs/generate', creditCheck('program'), creditDeduct('program'), async (c) => {
  const auth = c.get('auth');
  const userId = auth.userId;
  const userToken = c.req.header('Authorization')?.slice(7);

  const body = await c.req.json<{
    goal: string;
    days_per_week: number;
    split_type?: string;
    experience_level?: string;
    equipment?: string;
  }>();

  if (!body.goal) return c.json({ error: 'goal is required' }, 400);
  if (!body.days_per_week) return c.json({ error: 'days_per_week is required' }, 400);

  const executor = getToolExecutor('ai_programs_generate');
  if (!executor) return c.json({ error: 'ai_programs_generate executor not found' }, 500);

  try {
    const result = await executor(body as Record<string, unknown>, userId, userToken);
    return c.json(result);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Programs Generate Error]', msg);
    return c.json({ error: msg }, 500);
  }
});

// ─── Single-session generation (mobile Coach IA wizard) ───────
// Body: { energy: 1-10, duration: minutes, zone: haut|bas|full|cardio, equipment: salle|maison|outdoor|hotel }
// Returns: { result: { exercises: [{ name, sets, note? }], adaptation_note } }

const SESSION_ZONES: Record<string, string> = {
  haut: 'upper body (chest, back, shoulders, arms)',
  bas: 'lower body (quads, hamstrings, glutes, calves)',
  full: 'full body, balanced',
  cardio: 'light cardio and core, active recovery',
};
const SESSION_EQUIPMENT: Record<string, string> = {
  salle: 'full commercial gym',
  maison: 'home with dumbbells only',
  outdoor: 'outdoors, bodyweight only',
  hotel: 'hotel room, minimal equipment / bodyweight',
};

router.post('/session/generate', creditCheck('chat'), creditDeduct('chat'), async (c) => {
  const body = await c.req
    .json<{ energy?: number; duration?: number; zone?: string; equipment?: string }>()
    .catch(() => ({}) as { energy?: number; duration?: number; zone?: string; equipment?: string });

  const energy = Math.min(10, Math.max(1, Math.round(Number(body.energy) || 7)));
  const duration = Math.min(120, Math.max(10, Math.round(Number(body.duration) || 45)));
  const zone = SESSION_ZONES[body.zone ?? ''] ?? SESSION_ZONES.full;
  const equipment = SESSION_EQUIPMENT[body.equipment ?? ''] ?? SESSION_EQUIPMENT.salle;
  const exerciseCount = Math.max(3, Math.min(8, Math.round(duration / 9)));

  const prompt = `Generate ONE workout session in French.
Energy level today: ${energy}/10 (lower energy = lighter loads / fewer sets)
Duration: ${duration} minutes (about ${exerciseCount} exercises)
Target: ${zone}
Equipment: ${equipment}

Return ONLY valid JSON, no markdown:
{
  "adaptation_note": "one short sentence explaining how the session was adapted to the energy level",
  "exercises": [
    { "name": "Exercise name", "sets": "3 × 8-10", "note": "optional short tip" }
  ]
}`;

  try {
    const { text } = await generateText({
      model: AGENT_MODEL,
      messages: [{ role: 'user', content: prompt }],
      maxOutputTokens: 1500,
    });
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) throw new Error('Model returned no JSON');
    const parsed = JSON.parse(match[0]) as {
      adaptation_note?: unknown;
      exercises?: Array<{ name?: unknown; sets?: unknown; note?: unknown }>;
    };
    const exercises = (Array.isArray(parsed.exercises) ? parsed.exercises : [])
      .filter((e) => typeof e?.name === 'string' && e.name.length > 0)
      .map((e) => ({
        name: String(e.name),
        sets: String(e.sets ?? '3 × 10'),
        ...(typeof e.note === 'string' && e.note ? { note: e.note } : {}),
      }));
    if (exercises.length === 0) throw new Error('Model returned no exercises');
    return c.json({
      result: {
        exercises,
        adaptation_note: typeof parsed.adaptation_note === 'string' ? parsed.adaptation_note : undefined,
      },
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Session Generate Error]', msg);
    return c.json({ error: 'Failed to generate session' }, 500);
  }
});

export { router as aiRouter };
