import { PageHeader } from "@/components/ui/Card";
import { RankBoard } from "@/components/features/RankBoard";

export const metadata = { title: "Live Ranking" };

export default async function RankingPage() {
  return (
    <>
      <PageHeader
        title="Monthly Top Performers"
        subtitle="Ranked by Task Points earned this UTC calendar month. Rankings reset on the first day of each month; earned points and completion history are preserved. Portal time shows tracked foreground time for the same month and does not affect rank."
        action={
          <span className="flex items-center gap-2 text-sm text-ink-muted">
            <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-success" />
            Live Database Sync
          </span>
        }
      />
      <RankBoard />
    </>
  );
}
