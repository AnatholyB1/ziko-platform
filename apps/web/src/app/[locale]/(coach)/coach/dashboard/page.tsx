import { createServerSupabase } from '@/lib/supabase/server';
import { getCachedCoachUser } from '@/lib/coach/auth';
import { WelcomeCard } from '@/components/coach/WelcomeCard';
import { AlertsPanel } from '@/components/coach/AlertsPanel';

export default async function DashboardPage() {
  const { user } = await getCachedCoachUser();
  const supabase = await createServerSupabase();

  const [{ data: profile }, { data: alerts }] = await Promise.all([
    supabase
      .from('ziko_coach_profiles')
      .select('display_name, kyc_status')
      .eq('user_id', user.id)
      .single(),
    supabase
      .from('ziko_coach_alerts')
      .select('id, client_id, alert_type, severity, summary, is_read, created_at')
      .eq('coach_id', user.id)
      .eq('is_read', false)
      .order('created_at', { ascending: false })
      .limit(10),
  ]);

  // Resolve client names so alerts don't fall back to "Client inconnu".
  const clientIds = [...new Set((alerts ?? []).map((a) => a.client_id))];
  const { data: clientProfiles } = clientIds.length
    ? await supabase.from('ziko_user_profiles').select('id, name').in('id', clientIds)
    : { data: [] as { id: string; name: string | null }[] };
  const nameById = new Map((clientProfiles ?? []).map((p) => [p.id, p.name]));
  const alertsWithNames = (alerts ?? []).map((a) => ({ ...a, clientName: nameById.get(a.client_id) ?? undefined }));
  const displayName = profile?.display_name ?? user.email ?? 'Coach';
  const kycStatus = profile?.kyc_status ?? 'pending';

  return (
    <div className="flex flex-col gap-8">
      <WelcomeCard displayName={displayName} kycStatus={kycStatus} />
      <AlertsPanel initialAlerts={alertsWithNames} />
    </div>
  );
}
