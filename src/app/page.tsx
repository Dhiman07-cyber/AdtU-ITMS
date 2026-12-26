import LandingPage from '@/app/(landing)/page';

export default function Home() {
  // Always render LandingPage immediately on SSR and first paint so mobile
  // devices can never get stuck on a frozen full-screen AdtU logo loader
  // while JS bundles load or auth initializes. LandingPage handles redirecting
  // authenticated users once AuthContext resolves.
  return <LandingPage />;
}
