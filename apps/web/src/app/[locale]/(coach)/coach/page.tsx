import { redirect } from 'next/navigation';

// /coach has no landing page of its own: send coaches to the dashboard instead of a 404.
export default async function CoachIndexPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  redirect(`/${locale}/coach/dashboard`);
}
