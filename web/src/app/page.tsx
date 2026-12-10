import { Dashboard } from "@/components/Dashboard";
import { loadNett } from "@/lib/nett-load";

export const dynamic = "force-dynamic";

export default function Home() {
  return <Dashboard initial={loadNett()} />;
}
