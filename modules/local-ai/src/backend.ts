import {
  defineModule,
  type HandlerContext,
  type Json,
  type Status,
  type WidgetContext,
} from '@colony/sdk';
import { Chats, type ChatView } from './chats.ts';
import { AiError, connFor, connOf, models, version, type Kind } from './clients.ts';

/**
 * Local AI: a box on the dashboard to ask a model on the owner's own server. The question goes
 * browser → Colony → that server and nowhere else. The answer is collected here while it's
 * written, and the widget asks for it as the signed-in user (`context.load`): the widget's
 * regular `data` goes to everyone who sees the board, so it never holds any of the chat.
 */

export interface ChatData {
  integrationId: number;
  server: string;
  models: string[];
  /** The model to start with; null when the server has none. */
  model: string | null;
}

const chats = new Chats();

const text = (v: Json | undefined) => (typeof v === 'string' ? v.trim() : '');

/** A conversation belongs to one person in one widget. */
function keyOf(ctx: HandlerContext, widgetId: string): string {
  if (!ctx.actor?.id) throw new AiError('Sign in to use the chat.');
  return `${ctx.actor.type}:${ctx.actor.id}/${widgetId}`;
}

/** The model a widget names: Ollama's `llama3.2` is `llama3.2:latest` in its list. */
function starting(wanted: string, list: string[]): string | null {
  if (!wanted) return list[0] ?? null;
  return list.find((m) => m === wanted) ?? list.find((m) => m === `${wanted}:latest`) ?? wanted;
}

const integration = (kind: Kind) => ({
  async test(
    config: Record<string, Json>,
    secrets: Record<string, string>,
    { sdk }: HandlerContext,
  ): Promise<Status> {
    try {
      const c = connOf(kind, config, secrets);
      const list = await models(sdk, c);
      if (!list.length) {
        return {
          state: 'degraded',
          reason:
            kind === 'ollama'
              ? 'Connected, but Ollama has no model yet. Run "ollama pull llama3.2" on it, for example.'
              : 'Connected, but the server has no model loaded.',
        };
      }
      const v = await version(sdk, c);
      const count = `${list.length} ${list.length === 1 ? 'model' : 'models'}`;
      return { state: 'up', reason: v ? `Ollama ${v}, ${count}` : count };
    } catch (err) {
      return { state: 'down', reason: (err as Error).message.slice(0, 300) };
    }
  },
});

export default defineModule({
  onDisable: () => chats.stopAll(),

  widgets: {
    async chat(options, ctx: WidgetContext): Promise<ChatData | ChatView> {
      if (ctx.params.view === 'chat')
        return chats.view(keyOf(ctx, ctx.widgetId), Number(ctx.params.from) || 0);
      const c = connFor(ctx.integration);
      const list = await models(ctx.sdk, c);
      return {
        integrationId: ctx.integration!.id,
        server: ctx.integration!.name,
        models: list,
        model: starting(text(options.model), list),
      };
    },
  },

  actions: {
    ask(_target, params, ctx) {
      const question = text(params.text);
      if (!question) return { ok: false, message: 'Type a question first.' };
      try {
        chats.ask(ctx.sdk, keyOf(ctx, String(params.widgetId)), connFor(ctx.integration), {
          text: question,
          model: String(params.model),
          instructions: text(params.instructions),
        });
      } catch (err) {
        if (err instanceof AiError) return { ok: false, message: err.message };
        throw err;
      }
      return { ok: true };
    },
    stop(_target, params, ctx) {
      chats.stop(keyOf(ctx, String(params.widgetId)));
      return { ok: true };
    },
    clear(_target, params, ctx) {
      chats.clear(keyOf(ctx, String(params.widgetId)));
      return { ok: true };
    },
  },

  integrations: { ollama: integration('ollama'), openai: integration('openai') },
});
