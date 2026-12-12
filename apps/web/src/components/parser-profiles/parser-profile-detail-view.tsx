import { BackLink } from "@/components/layout/back-link";
import { ParserProfileGovernance } from "@/components/parser-profiles/parser-profile-governance";
import { getParserProfileVersion } from "@/lib/api-client";
import type { MessageKey } from "@/lib/i18n/catalog";
import { getServerLocale } from "@/lib/i18n/server";
import { createTranslator } from "@/lib/i18n/translator";
import {
  canApproveParserProfiles,
  canReadParserProfiles,
  canTrainParserProfiles,
} from "@/lib/permissions";
import { getServerApiOptions, getServerCurrentUser } from "@/lib/server-auth";

/** Shared by the profile detail and review routes; only the way back differs. */
export async function ParserProfileDetailView({
  backHref,
  backLabelKey,
  id,
}: {
  backHref: string;
  backLabelKey: MessageKey;
  id: string;
}) {
  const [locale, currentUser, apiOptions] = await Promise.all([
    getServerLocale(),
    getServerCurrentUser(),
    getServerApiOptions(),
  ]);
  const { t } = createTranslator(locale);
  if (!canReadParserProfiles(currentUser)) {
    return <main className="px-4 py-8 sm:px-6 lg:px-8" data-parser-profile-workspace="true"><p className="border-l-4 border-amber-500 bg-amber-50 px-4 py-3 text-sm text-amber-950">{t("i18n.parserProfiles.permissionDenied")}</p></main>;
  }
  const profile = await getParserProfileVersion(id, apiOptions);
  return (
    <main className="px-4 py-8 sm:px-6 lg:px-8" data-parser-profile-workspace="true">
      <BackLink href={backHref} label={t(backLabelKey)} />
      <header className="mt-5 border-b border-[var(--line-soft)] pb-5">
        <h1 className="font-control text-2xl font-semibold">{t("i18n.parserProfiles.detail")}</h1>
        <p className="mt-2 max-w-3xl text-sm text-[var(--muted)]">{t("i18n.parserProfiles.subtitle")}</p>
      </header>
      <ParserProfileGovernance
        canApprove={canApproveParserProfiles(currentUser)}
        canTrain={canTrainParserProfiles(currentUser)}
        initialProfile={profile}
      />
    </main>
  );
}
