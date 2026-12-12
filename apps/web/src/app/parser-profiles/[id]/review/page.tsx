import { ParserProfileDetailView } from "@/components/parser-profiles/parser-profile-detail-view";

export const dynamic = "force-dynamic";

export default async function ParserProfileReviewPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return (
    <ParserProfileDetailView
      backHref={`/parser-profiles/${encodeURIComponent(id)}`}
      backLabelKey="i18n.parserProfiles.backToDetail"
      id={id}
    />
  );
}
