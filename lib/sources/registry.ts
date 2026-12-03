import type { IngestSource } from "@/lib/domain";
import { ashbyAdapter } from "@/lib/sources/ashby";
import { greenhouseAdapter } from "@/lib/sources/greenhouse";
import { leverAdapter } from "@/lib/sources/lever";
import { optionalAdapters } from "@/lib/sources/optional";
import { amazonAdapter } from "@/lib/sources/amazon";
import { publicAdapters } from "@/lib/sources/public";
import { smartrecruitersAdapter } from "@/lib/sources/smartrecruiters";
import type { BoardAdapter, OptionalAdapter } from "@/lib/sources/types";
import { workableAdapter } from "@/lib/sources/workable";
import { gemAdapter, oracleAdapter, teamtailorAdapter, ultiproAdapter } from "@/lib/sources/feed-only";
import { bamboohrAdapter, breezyAdapter, icimsAdapter, jazzhrAdapter, recruiteeAdapter, ripplingAdapter, workdayAdapter } from "@/lib/sources/more";

export const boardAdapters: Record<IngestSource, BoardAdapter> = {
  greenhouse: greenhouseAdapter,
  lever: leverAdapter,
  ashby: ashbyAdapter,
  smartrecruiters: smartrecruitersAdapter,
  workable: workableAdapter,
  workday: workdayAdapter,
  icims: icimsAdapter,
  recruitee: recruiteeAdapter,
  bamboohr: bamboohrAdapter,
  breezy: breezyAdapter,
  rippling: ripplingAdapter,
  jazzhr: jazzhrAdapter,
  gem: gemAdapter,
  ultipro: ultiproAdapter,
  oracle: oracleAdapter,
  teamtailor: teamtailorAdapter,
};

export function getBoardAdapter(source: IngestSource): BoardAdapter {
  return boardAdapters[source];
}

export function enabledOptionalAdapters(): OptionalAdapter[] {
  return [...optionalAdapters, ...publicAdapters, amazonAdapter].filter((adapter) => adapter.enabled());
}
