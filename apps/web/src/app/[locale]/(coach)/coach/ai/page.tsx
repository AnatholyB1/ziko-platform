import { getCachedCoachUser } from '@/lib/coach/auth';
import { QueryProvider } from '@/components/coach/QueryProvider';
import { AIChatClient } from './AIChatClient';

export default async function AIPage() {
  const { user } = await getCachedCoachUser();

  // La liste des conversations et la conversation à ouvrir sont chargées côté client
  // (historique, filtres, ouverture de la plus récente si < 24 h).
  return (
    <QueryProvider>
      <AIChatClient userId={user.id} />
    </QueryProvider>
  );
}
