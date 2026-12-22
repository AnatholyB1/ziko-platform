'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  deleteConversation,
  fetchAthletes,
  fetchConversations,
  renameConversation,
  type AIConversationList,
} from '@/lib/coach/aiConversations';

export const aiConversationsKey = (userId: string) => ['coach-ai-conversations', userId] as const;
export const aiMessagesKey = (userId: string, conversationId: string) =>
  ['coach-ai-messages', userId, conversationId] as const;
export const aiAthletesKey = (userId: string) => ['coach-ai-athletes', userId] as const;

export function useConversationList(userId: string) {
  return useQuery({
    queryKey: aiConversationsKey(userId),
    queryFn: fetchConversations,
    staleTime: 60_000,
  });
}

export function useAIAthletes(userId: string) {
  return useQuery({
    queryKey: aiAthletesKey(userId),
    queryFn: fetchAthletes,
    staleTime: 60_000,
  });
}

export function useRenameConversation(userId: string) {
  const qc = useQueryClient();
  const key = aiConversationsKey(userId);
  return useMutation({
    mutationFn: ({ id, title }: { id: string; title: string }) => renameConversation(id, title),
    onMutate: async ({ id, title }) => {
      await qc.cancelQueries({ queryKey: key });
      const previous = qc.getQueryData<AIConversationList>(key);
      if (previous) {
        qc.setQueryData<AIConversationList>(key, {
          ...previous,
          conversations: previous.conversations.map((c) => (c.id === id ? { ...c, title } : c)),
        });
      }
      return { previous };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.previous) qc.setQueryData(key, ctx.previous);
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: key });
    },
  });
}

export function useDeleteConversation(userId: string) {
  const qc = useQueryClient();
  const key = aiConversationsKey(userId);
  return useMutation({
    mutationFn: (id: string) => deleteConversation(id),
    onSuccess: (_data, id) => {
      const previous = qc.getQueryData<AIConversationList>(key);
      if (previous) {
        const target = previous.conversations.find((c) => c.id === id);
        const by_client = { ...previous.counts.by_client };
        if (target?.client_id && by_client[target.client_id]) {
          by_client[target.client_id] -= 1;
        }
        qc.setQueryData<AIConversationList>(key, {
          conversations: previous.conversations.filter((c) => c.id !== id),
          counts: {
            all: Math.max(0, previous.counts.all - 1),
            general: target && !target.client_id ? Math.max(0, previous.counts.general - 1) : previous.counts.general,
            by_client,
          },
        });
      }
      qc.removeQueries({ queryKey: ['coach-ai-messages'], predicate: (q) => q.queryKey[2] === id });
      void qc.invalidateQueries({ queryKey: key });
    },
  });
}
