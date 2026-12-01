import { Suspense } from "react";
import { JobsView } from "@/components/jobs/jobs-view";
import { history } from "@/lib/ai/assistant";
import { currentProfile } from "@/lib/current";
import { parseFilters } from "@/lib/filters";
import type { JobFilters } from "@/lib/domain";
import { markFeedVisit, searchJobs } from "@/lib/services/jobs";
import { OWNER_NAME } from "@/lib/profile/defaults";

export const dynamic = "force-dynamic";

export default async function JobsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const { profile } = await currentProfile();
  const filters = parseFilters(params);
  const selected = typeof params.job === "string" ? params.job : null;
  const firstName = OWNER_NAME.split(" ")[0];
  return (
    <Suspense fallback={<JobsView jobs={[]} total={0} newSinceVisit={0} filters={filters} selectedId={null} firstName={firstName} initialMessages={[]} loading />}>
      <FeedResults profileId={profile.id} filters={filters} selectedId={selected} firstName={firstName} />
    </Suspense>
  );
}

async function FeedResults({
  profileId,
  filters,
  selectedId,
  firstName,
}: {
  profileId: string;
  filters: JobFilters;
  selectedId: string | null;
  firstName: string;
}) {
  const since = await markFeedVisit(profileId);
  const [result, messages] = await Promise.all([searchJobs(profileId, filters, { since, sinceFallbackHours: 24 }), history(profileId)]);
  return (
    <JobsView
      jobs={result.jobs}
      total={result.total}
      totalCapped={result.totalCapped}
      newSinceVisit={result.newSinceVisit}
      filters={filters}
      selectedId={selectedId}
      firstName={firstName}
      initialMessages={messages}
    />
  );
}
